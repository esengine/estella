import { describe, expect, it, vi } from 'vitest';
import type { PrefabServer, PreparedSpawnable } from '../src/prefab/prefabServer';
import {
    Builder, BuildGhost, BuildPiece, BuildSocket, groundPose, linkPiece, mateFrame, matesOf, builtSockets, pieceBlockers, pieceBox, removePiece,
    snapPiece, socketsFit, composeFrame, pieceZone, footingOn, type BuildPieceData, type SocketSpec,
} from '../src/gameplay/building';
import { Children, Parent, Transform } from '../src/ecs/component';
import { q } from '../src/math/quat';
import { Planet } from '../src/terrain/planetPlugin';
import type { Quat, Vec3 } from '../src/types';

const close = (a: Vec3, b: Vec3) => {
    expect(a.x).toBeCloseTo(b.x, 4);
    expect(a.y).toBeCloseTo(b.y, 4);
    expect(a.z).toBeCloseTo(b.z, 4);
};
const forward = (r: Quat) => q.rotate(r, { x: 0, y: 0, z: 1 });
const upOf = (r: Quat) => q.rotate(r, { x: 0, y: 1, z: 0 });

/** A turn that points a socket's +Z along the given axis, +Y staying up. */
function facing(x: number, z: number): Quat {
    return q.axis('y', Math.atan2(x, z));
}

/** A 400 by 400 floor's four edges, each facing out. */
function floorSockets(kind = 'floor-edge', mates: string[] = []): SocketSpec[] {
    return [
        { kind, mates, position: { x: 200, y: 0, z: 0 }, rotation: facing(1, 0) },
        { kind, mates, position: { x: -200, y: 0, z: 0 }, rotation: facing(-1, 0) },
        { kind, mates, position: { x: 0, y: 0, z: 200 }, rotation: facing(0, 1) },
        { kind, mates, position: { x: 0, y: 0, z: -200 }, rotation: facing(0, -1) },
    ];
}

function builtAt(at: Vec3, sockets = floorSockets()) {
    return sockets.map((s, i) => ({
        ...composeFrame({ position: at, rotation: q.create() }, s), kind: s.kind, mates: s.mates, socket: 100 + i, piece: 99, pieceRotation: q.create(), link: 0,
    }));
}

const CENTRE: Vec3 = { x: 0, y: 10, z: 0 };

describe('fitting sockets', () => {
    it('reads mates, and an empty list is its own kind', () => {
        expect(matesOf('edge', '')).toEqual(['edge']);
        expect(matesOf('edge', ' wall-base, edge ')).toEqual(['wall-base', 'edge']);
    });

    it('fits two sockets only when each names the other', () => {
        const floor = { kind: 'floor-edge', mates: ['floor-edge', 'wall-base'] };
        const wall = { kind: 'wall-base', mates: ['floor-edge'] };
        expect(socketsFit(floor, wall)).toBe(true);
        expect(socketsFit({ kind: 'floor-edge', mates: [] }, wall)).toBe(false);
    });

    it('lays the piece socket on the target, facing it, sharing its up', () => {
        const target = { position: { x: 30, y: 5, z: -7 }, rotation: q.normalize(q.mul(q.axis('z', 0.4), facing(1, 0))) };
        const local = { position: { x: -200, y: 0, z: 0 }, rotation: facing(-1, 0) };
        const pose = mateFrame(local, target);
        const world = composeFrame(pose, local);
        close(world.position, target.position);
        const f = forward(world.rotation), g = forward(target.rotation);
        expect(f.x * g.x + f.y * g.y + f.z * g.z).toBeCloseTo(-1, 5);
        close(upOf(world.rotation), upOf(target.rotation));
    });
});

describe('snapping a held piece', () => {
    it('puts the next floor out where it is aimed', () => {
        const open = builtAt({ x: 0, y: 0, z: 0 });
        const east = snapPiece(floorSockets(), CENTRE, open, { x: 450, y: 0, z: 30 }, 400)!;
        close(composeFrame(east.pose, { position: CENTRE, rotation: q.create() }).position, { x: 400, y: 10, z: 0 });
        expect(east.target!.socket).toBe(100);
        const north = snapPiece(floorSockets(), CENTRE, open, { x: -20, y: 0, z: -470 }, 400)!;
        close(composeFrame(north.pose, { position: CENTRE, rotation: q.create() }).position, { x: 0, y: 10, z: -400 });
    });

    it('keeps a square floor square with the one it fits to', () => {
        const snap = snapPiece(floorSockets(), CENTRE, builtAt({ x: 0, y: 0, z: 0 }), { x: 450, y: 0, z: 0 }, 400)!;
        expect(Math.abs(snap.pose.rotation.w)).toBeCloseTo(1, 5);
    });

    it('offers the next way that is clear when the nearest is taken', () => {
        const wall: SocketSpec = { kind: 'wall-base', mates: ['floor-edge'], position: { x: 0, y: 0, z: 0 }, rotation: facing(0, -1) };
        const floor = floorSockets('floor-edge', ['floor-edge', 'wall-base']);
        const built = builtAt({ x: 0, y: 0, z: 0 }, floor);
        const all = [...floor, wall];
        const taken = (snap: { socket: number }) => snap.socket !== 4;
        const snap = snapPiece(all, CENTRE, built, { x: 450, y: 0, z: 0 }, 400, 0, (c) => !taken(c))!;
        expect(snap.socket).toBe(4);
        close(snap.pose.position, { x: 200, y: 0, z: 0 });
    });

    it('turns through the other sockets that fit the same target, keeping the place', () => {
        const open = builtAt({ x: 0, y: 0, z: 0 });
        const a = snapPiece(floorSockets(), CENTRE, open, { x: 450, y: 0, z: 0 }, 400, 0)!;
        const b = snapPiece(floorSockets(), CENTRE, open, { x: 450, y: 0, z: 0 }, 400, 1)!;
        expect(b.socket).not.toBe(a.socket);
        expect(b.target!.socket).toBe(a.target!.socket);
        close(b.pose.position, { x: 400, y: 0, z: 0 });
        expect(Math.abs(q.dot(a.pose.rotation, b.pose.rotation))).toBeLessThan(0.99);
    });

    it('fits nothing out of reach, or of another kind', () => {
        const open = builtAt({ x: 0, y: 0, z: 0 });
        expect(snapPiece(floorSockets(), CENTRE, open, { x: 2000, y: 0, z: 0 }, 400)).toBeNull();
        expect(snapPiece(floorSockets('pipe'), CENTRE, open, { x: 450, y: 0, z: 0 }, 400)).toBeNull();
    });

    it('stands a piece on the ground along the planet up', () => {
        const pose = groundPose({ x: 1000, y: 0, z: 0 }, [1, 0, 0], 0.5);
        close(upOf(pose.rotation), { x: 1, y: 0, z: 0 });
        close(pose.position, { x: 1000, y: 0, z: 0 });
    });

    it('shrinks the body box by the inset and turns it with the piece', () => {
        const piece: BuildPieceData = { size: { x: 400, y: 20, z: 300 }, centre: { x: 0, y: 10, z: 0 }, grounded: true, inset: 5, clearance: 0, footing: 0 };
        const box = pieceBox(groundPose({ x: 0, y: 0, z: 0 }, [1, 0, 0], 0), piece);
        close(box.halfExtents, { x: 195, y: 5, z: 145 });
        close(box.centre, { x: 10, y: 0, z: 0 });
    });
});

function makeWorld() {
    const store = new Map<unknown, Map<number, any>>();
    const alive = new Set<number>();
    const mapOf = (c: unknown) => {
        let m = store.get(c);
        if (!m) { m = new Map(); store.set(c, m); }
        return m;
    };
    // Every edit is one row; a cursor holds how far it has read.
    const rows: Array<{ component: unknown; entity: number }> = [];
    const cursors: Array<{ component: unknown; at: number }> = [];
    const wrote = (component: unknown, entity: number) => { rows.push({ component, entity }); };
    const world = {
        entityLifetime: Symbol(),
        isDestructionPending: () => false,
        mutationSequence: () => rows.length,
        registerMutationCursor(component: unknown) { return cursors.push({ component, at: rows.length }) - 1; },
        disposeMutationCursor() {},
        advanceMutationCursor(_c: unknown, _kind: string, reader: number, through: number) { cursors[reader]!.at = through; },
        mutationsForCursor(component: unknown, _kind: string, reader: number) {
            return rows.slice(cursors[reader]!.at).filter((r) => r.component === component).map((r) => r.entity);
        },
        insert(e: number, c: unknown, d: unknown) { alive.add(e); mapOf(c).set(e, d); wrote(c, e); },
        get(e: number, c: unknown) { return mapOf(c).get(e); },
        has(e: number, c: unknown) { return mapOf(c).has(e); },
        valid(e: number) { return alive.has(e); },
        update(e: number, c: unknown, edit: (d: any) => void) { edit(mapOf(c).get(e)); wrote(c, e); },
        despawn(e: number) {
            for (const child of mapOf(Children).get(e)?.entities ?? []) world.despawn(child);
            alive.delete(e);
            for (const [c, m] of store) if (m.delete(e)) wrote(c, e);
        },
        getEntitiesWithComponents(comps: unknown[]) {
            const [first, ...rest] = comps;
            return [...mapOf(first).keys()].filter(e => rest.every(c => mapOf(c).has(e)));
        },
    };
    return world as any;
}

const PIECE: BuildPieceData = { size: { x: 400, y: 20, z: 400 }, centre: { x: 0, y: 10, z: 0 }, grounded: true, inset: 10, clearance: 0, footing: 0 };

/** A floor piece at `at`, its sockets children numbered from `id + 1`. */
function addFloor(world: any, id: number, at: Vec3) {
    world.insert(id, Transform, { position: { ...at }, rotation: q.create(), scale: { x: 1, y: 1, z: 1 } });
    world.insert(id, BuildPiece, { ...PIECE });
    const children: number[] = [];
    floorSockets().forEach((s, i) => {
        const socket = id + 1 + i;
        world.insert(socket, Transform, { position: s.position, rotation: s.rotation, scale: { x: 1, y: 1, z: 1 } });
        world.insert(socket, Parent, { entity: id });
        world.insert(socket, BuildSocket, { kind: 'floor-edge', mates: '', link: 0 });
        children.push(socket);
    });
    world.insert(id, Children, { entities: children });
}

describe('holding a build piece', () => {
    function kit(canPlace = () => true) {
        const world = makeWorld();
        world.getComponentTypes = () => [];
        world.setEntitySelfActive = vi.fn();
        const prepare = vi.fn<PrefabServer['prepare']>();
        const builder = new Builder(world, { prepare } as unknown as PrefabServer, () => null, { canPlace });
        const piece = (id: number) => ({
            spawn: vi.fn(() => {
                const root = id;
                id += 10;
                addFloor(world, root, { x: 0, y: 0, z: 0 });
                return { root, entities: new Map() };
            }),
            release: vi.fn(),
        }) as unknown as PreparedSpawnable;
        return { builder, world, prepare, piece };
    }

    it('retires the preview on placement and invalidates an aim when its support is removed', async () => {
        const { builder, world, prepare, piece } = kit();
        prepare.mockResolvedValue(piece(10));
        await builder.hold('floor');
        builder.aim({ x: 0, y: 0, z: 0 });
        const base = builder.place()!;
        expect(base).toBe(20);
        expect(world.setEntitySelfActive).toHaveBeenLastCalledWith(10, false);
        expect(builder.aimed).toBeNull();
        expect(builder.aim({ x: 200, y: 0, z: 0 })?.snap.target).toBeTruthy();
        builder.remove(base);
        expect(world.setEntitySelfActive).toHaveBeenLastCalledWith(10, false);
        expect(builder.aimed).toBeNull();
        expect(builder.place()).toBeNull();
        expect(builder.aim({ x: 200, y: 0, z: 0 })?.clear).toBe(true);
        expect(world.setEntitySelfActive).toHaveBeenLastCalledWith(10, true);
    });

    it('checks game rules during preview and again before spawning', async () => {
        let stocked = false;
        const { builder, prepare, piece } = kit(() => stocked);
        const floor = piece(10);
        prepare.mockResolvedValue(floor);
        await builder.hold('floor');
        const hit = { x: 50, y: 0, z: 100 };
        expect(builder.aim(hit)?.clear).toBe(false);
        stocked = true;
        expect(builder.aim(hit)?.clear).toBe(true);
        stocked = false;
        expect(builder.place()).toBeNull();
        expect(builder.aimed?.clear).toBe(false);
        expect(floor.spawn).toHaveBeenCalledTimes(1);
        stocked = true;
        expect(builder.aim(hit)?.clear).toBe(true);
    });

    it('hides a missed aim and prevents a placement at the previous hit', async () => {
        const { builder, world, prepare, piece } = kit();
        prepare.mockResolvedValue(piece(10));
        await builder.hold('floor');
        const hit = { x: 50, y: 0, z: 100 };
        expect(builder.aim(hit)?.clear).toBe(true);
        expect(builder.aim(null)).toBeNull();
        expect(world.setEntitySelfActive).toHaveBeenLastCalledWith(10, false);
        expect(builder.aimed).toBeNull();
        expect(builder.place()).toBeNull();
        expect(builder.aim(hit)?.clear).toBe(true);
        expect(world.setEntitySelfActive).toHaveBeenLastCalledWith(10, true);
    });

    it.each([false, true])('releases a late load after dropping the piece (replaced: %s)', async replace => {
        const { builder, prepare, piece } = kit();
        let complete!: (prepared: PreparedSpawnable) => void;
        prepare.mockReturnValueOnce(new Promise<PreparedSpawnable>(resolve => { complete = resolve; }));
        const late = piece(10);
        const pending = builder.hold('floor');
        if (replace) {
            prepare.mockResolvedValueOnce(piece(20));
            await builder.hold('wall');
        } else builder.drop();
        complete(late);
        await pending;
        expect(late.spawn).not.toHaveBeenCalled();
        expect(late.release).toHaveBeenCalledTimes(1);
        expect(builder.ghost).toBe(replace ? 20 : 0);
    });
});

describe('a built base', () => {
    it('joins the sockets a piece lands on, and opens them when it goes', () => {
        const world = makeWorld();
        addFloor(world, 10, { x: 0, y: 0, z: 0 });
        expect(builtSockets(world)).toHaveLength(4);
        addFloor(world, 20, { x: 400, y: 0, z: 0 });
        expect(linkPiece(world, 20)).toBe(1);
        expect(world.get(11, BuildSocket).link).toBe(22);
        expect(world.get(22, BuildSocket).link).toBe(11);
        expect(builtSockets(world)).toHaveLength(8);
        expect(builtSockets(world).filter((s: { link: number }) => s.link)).toHaveLength(2);
        removePiece(world, 20);
        expect(world.get(11, BuildSocket).link).toBe(0);
        expect(builtSockets(world)).toHaveLength(4);
    });

    it('leaves a held ghost out of the open sockets', () => {
        const world = makeWorld();
        addFloor(world, 10, { x: 0, y: 0, z: 0 });
        addFloor(world, 20, { x: 1000, y: 0, z: 0 });
        world.insert(20, BuildGhost, { blocked: false });
        expect(builtSockets(world).every((s: { piece: number }) => s.piece === 10)).toBe(true);
    });

    it('names blockers by their piece, past the ground and the ghost', () => {
        const world = makeWorld();
        addFloor(world, 10, { x: 0, y: 0, z: 0 });
        addFloor(world, 20, { x: 1000, y: 0, z: 0 });
        world.insert(20, BuildGhost, { blocked: false });
        const asked: unknown[] = [];
        const queries = {
            overlapBox: (...args: unknown[]) => {
                asked.push(args);
                return [11, 21, 77, 5].map(entity => ({ entity, x: 0, y: 0, z: 0 }));
            },
        };
        const blockers = pieceBlockers(world, queries as any, groundPose({ x: 0, y: 0, z: 0 }, null, 0), PIECE, new Set([5]));
        expect(blockers.sort()).toEqual([10, 77]);
        expect((asked[0] as unknown[])[3]).toBeDefined();
    });
});

describe('the ground a piece reserves', () => {
    const FOUNDATION: BuildPieceData = { size: { x: 400, y: 40, z: 400 }, centre: { x: 0, y: 20, z: 0 }, grounded: true, inset: 10, clearance: 150, footing: 200 };

    it('is the footprint at the base of its box, turned with it, kept clear out to its clearance', () => {
        const zone = pieceZone('build:7', { position: { x: 100, y: 50, z: 0 }, rotation: q.axis('y', Math.PI / 2) }, FOUNDATION)!;
        expect(zone.shape.x).toBeCloseTo(100, 4);
        expect(zone.shape.y).toBeCloseTo(50, 4);
        expect(zone.shape.halfX).toBe(200);
        expect(zone.falloff).toBe(150);
        expect(zone.excludes).toEqual(['*']);
        // It keeps the world off and leaves the ground as it is.
        expect('flatten' in zone).toBe(false);
        // A quarter turn about up points the piece's x along -z.
        expect(zone.shape.facing[2]).toBeCloseTo(-1, 6);
        expect(zone.shape.yaw).toBeCloseTo(-Math.PI / 2, 6);
    });

    it('is none for a piece that keeps nothing off', () => {
        expect(pieceZone('a', { position: { x: 0, y: 0, z: 0 }, rotation: q.create() }, { ...FOUNDATION, clearance: 0 })).toBeNull();
    });
});

describe('a footing on uneven ground', () => {
    it('stands the base at the highest ground and reaches down to the lowest', () => {
        const f = footingOn([0, 30, -40, 10], 100);
        expect(f.lift).toBe(30);
        expect(f.drop).toBe(70);
        expect(f.fits).toBe(true);
    });

    it('may not go where the ground falls further than the footing reaches, or is missing under part of it', () => {
        expect(footingOn([0, 30, -80], 100).fits).toBe(false);
        expect(footingOn([0, 10, null], 100).fits).toBe(false);
        expect(footingOn([null, null], 100).fits).toBe(false);
    });

    it('lifts a held foundation onto a slope and refuses one too steep, leaving the ground as it is', async () => {
        const world = makeWorld();
        world.getComponentTypes = () => [];
        world.setEntitySelfActive = vi.fn();
        world.valid ??= () => true;
        const GROUND = 99;
        world.insert(GROUND, Planet, {});
        // Ground rising along +x: a slope of `grade` units up per unit across.
        let grade = 0.1;
        const queries = {
            overlapBox: () => [],
            raycastAll: (from: Vec3, dir: Vec3) => {
                const ground = from.x * grade;
                const fraction = (from.y - ground) / -dir.y;
                return [{ entity: GROUND, fraction, exitFraction: 1, thickness: 0, x: from.x, y: ground, z: from.z, normalX: 0, normalY: 1, normalZ: 0 }];
            },
        };
        const prepare = vi.fn<PrefabServer['prepare']>();
        const builder = new Builder(world, { prepare } as unknown as PrefabServer, () => queries as any);
        prepare.mockResolvedValue({
            spawn: vi.fn(() => {
                addFloor(world, 10, { x: 0, y: 0, z: 0 });
                world.insert(10, BuildPiece, { ...PIECE, footing: 100 });
                return { root: 10, entities: new Map() };
            }),
            release: vi.fn(),
        } as unknown as PreparedSpawnable);
        await builder.hold('foundation');
        // Aimed at the ground under its middle: its footprint runs from x -200 to 200, so the ground there is from -20 to 20.
        const gentle = builder.aim({ x: 0, y: 0, z: 0 }, { up: [0, 1, 0] })!;
        expect(gentle.snap.pose.position.y).toBeCloseTo(20, 3);
        expect(gentle.footing!.drop).toBeCloseTo(40, 3);
        expect(gentle.clear).toBe(true);
        grade = 0.5;
        const steep = builder.aim({ x: 0, y: 0, z: 0 }, { up: [0, 1, 0] })!;
        expect(steep.footing!.drop).toBeCloseTo(200, 3);
        expect(steep.clear).toBe(false);
        expect(builder.place()).toBeNull();
    });
});
