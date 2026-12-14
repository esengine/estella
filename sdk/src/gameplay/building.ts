// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  building.ts
 * @brief Building from pieces that snap together: a floor, a wall, a ramp or a wheel is a prefab with sockets, and a piece held up to a
 *        built one fits where a socket of each meets.
 *
 * @details A {@link BuildPiece} is the root of a piece and says how big a body it stands in. A {@link BuildSocket} is an entity under it,
 *          placed where the piece meets a neighbour: its +Z points out of the piece toward where the neighbour lies, its +Y is the up the
 *          two agree on. Two sockets fit when each names the other's kind among its mates, and a piece fits to a built socket by turning
 *          and moving so that one of its own sockets lies on it, facing it.
 *
 *          The questions are pure ({@link snapPiece}, {@link groundPose}, {@link mateFrame}, {@link pieceBlockers}): handed the sockets and
 *          the place aimed at, they answer where the piece goes and what is in the way. {@link Builder} is the loop a build mode runs every
 *          frame over them - a see-through copy of the held piece that follows the aim, turns, and is set down as a real piece whose sockets
 *          are linked to the ones it landed on. What is aimed with, which pieces a player may hold, what a piece costs and what input turns
 *          it are the game's.
 *
 *          Up is the world's: round a planet a piece set on the ground stands along the planet's up there, and a piece fitted to a built
 *          one takes that one's up, so a base keeps square to the foundation it grew from.
 */
import { defineComponent, getComponent, Transform, Parent, Children, MeshRenderer, type ComponentDef } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity, Quat, Vec3 } from '../types';
import { q } from '../math/quat';
import { standingOn } from './movement';
import { gravityAt } from '../physics3d/gravityField';
import type { Physics3DQueries } from '../physics3d/Physics3DQueries';
import type { PrefabServer, PreparedSpawnable } from '../prefab/prefabServer';

/** The fields of the `BuildPiece` component. @experimental */
export interface BuildPieceData {
    /** The box the piece's body fills, in its own frame: nothing else may be inside it where it is set down. */
    size: Vec3;
    /** Where that box's centre is, from the piece's origin. */
    centre: Vec3;
    /** May stand on the ground by itself. Off, it is only ever fitted to a built piece (a window to a wall). */
    grounded: boolean;
    /** How far in from the box's faces the clear test starts, so a neighbour that only touches it, or ground it sinks into, does not count. */
    inset: number;
    /**
     * How far round its footprint what grows and lies on the ground (plants, grass, stones placed by a generated world) is kept off, thinning out
     * to this distance; 0 keeps nothing off. Needs a Builder handed the world's zones.
     */
    clearance: number;
    /**
     * How deep its footing reaches below its base, set on the ground (a foundation): the ground is left as it is, the piece stands with its
     * base at the highest ground under its footprint and its footing reaches down to the rest, and it may not go where the ground under it
     * falls further than this. 0 stands it where it is aimed.
     */
    footing: number;
}

/** A piece to build with: the root of a prefab whose {@link BuildSocket}s are where neighbours fit. @experimental */
export const BuildPiece: ComponentDef<BuildPieceData> = defineComponent<BuildPieceData>('BuildPiece', {
    size: { x: 400, y: 20, z: 400 },
    centre: { x: 0, y: 10, z: 0 },
    grounded: true,
    inset: 10,
    clearance: 0,
    footing: 0,
}, {
    worldUnitFields: ['size', 'centre', 'inset', 'clearance', 'footing'],
    fields: {
        size: { tooltip: 'The box the piece fills, in its own frame. Placement asks that nothing else is in it.' },
        centre: { tooltip: 'Where the box\'s centre is, from the piece\'s origin.' },
        grounded: { tooltip: 'May stand on the ground by itself. Off, it only fits to a built piece.' },
        inset: { min: 0, advanced: true, tooltip: 'How far in from the box\'s faces the clear test starts: a neighbour that only touches it, or ground it sinks into, does not count.' },
        clearance: { min: 0, tooltip: 'How far round its footprint plants, grass and stones of a generated world are kept off, thinning out to this distance. 0 keeps nothing off.' },
        footing: { min: 0, tooltip: 'How deep its footing reaches below its base, on the ground (a foundation). The ground is left as it is: the base stands at the highest ground under the footprint and the footing reaches down to the rest; where the ground falls further than this it may not go. 0 stands it where it is aimed.' },
    },
});

/** The fields of the `BuildSocket` component. @experimental */
export interface BuildSocketData {
    /** What this socket is, such as 'floor-edge' or 'wall-top'. */
    kind: string;
    /** The kinds it fits, comma separated; empty fits its own kind. */
    mates: string;
    /** Engine-written: the socket it is joined to, 0 while open. */
    link: Entity;
}

/**
 * Where a piece meets a neighbour, on an entity under the piece: +Z points out of the piece toward where the neighbour lies, +Y is the
 * up the two agree on. @experimental
 */
export const BuildSocket: ComponentDef<BuildSocketData> = defineComponent<BuildSocketData>('BuildSocket', {
    kind: 'edge',
    mates: '',
    link: 0 as Entity,
}, {
    entityFields: ['link'],
    readonlyFields: ['link'],
    fields: {
        kind: { tooltip: 'What this socket is, such as floor-edge or wall-top.' },
        mates: { tooltip: 'The kinds it fits, comma separated. Empty fits its own kind.' },
        link: { advanced: true, tooltip: 'The socket it is joined to; 0 while open. Written when a piece is set down.' },
    },
});

/** Marks the see-through copy a {@link Builder} holds: its sockets are not open to fit to, and it is never a blocker. @experimental */
export const BuildGhost: ComponentDef<{ blocked: boolean }> = defineComponent<{ blocked: boolean }>('BuildGhost', { blocked: false }, {
    readonlyFields: ['blocked'],
});

/** A place and a turn. */
export interface BuildFrame {
    position: Vec3;
    rotation: Quat;
}

/** A socket as the solver sees it: where it is, in a piece's frame or the world's. */
export interface SocketSpec extends BuildFrame {
    kind: string;
    /** The kinds it fits; empty fits its own kind. */
    mates: readonly string[];
}

/**
 * A socket of a built piece, in the world's frame. A socket is not used up by what fits to it - a floor's edge holds the next floor and the
 * wall along it - so what may still go there is the clear test's to say, not the socket's.
 */
export interface BuiltSocket extends SocketSpec {
    socket: Entity;
    piece: Entity;
    /** How the piece it is on is turned: a piece fitted to it keeps square with it where it can. */
    pieceRotation: Quat;
    /** The socket it was first joined to, or 0. */
    link: Entity;
}

/** Where a held piece goes: its pose, and the built socket and its own socket it fits by, or none for a piece stood on the ground. */
export interface BuildSnap {
    pose: BuildFrame;
    target: BuiltSocket | null;
    /** The index of the held piece's socket that lies on the target; -1 on the ground. */
    socket: number;
}

const HALF_TURN_ABOUT_UP: Quat = { w: 0, x: 0, y: 1, z: 0 };

/** The kinds a socket's `mates` field names; empty is its own kind. */
export function matesOf(kind: string, mates: string): string[] {
    const named = mates.split(',').map((m) => m.trim()).filter((m) => m.length > 0);
    return named.length > 0 ? named : [kind];
}

/** Whether two sockets fit: each names the other's kind among its mates. */
export function socketsFit(a: Pick<SocketSpec, 'kind' | 'mates'>, b: Pick<SocketSpec, 'kind' | 'mates'>): boolean {
    const am = a.mates.length > 0 ? a.mates : [a.kind];
    const bm = b.mates.length > 0 ? b.mates : [b.kind];
    return am.includes(b.kind) && bm.includes(a.kind);
}

/** `local` taken out of the frame `parent` names, into the frame `parent` is in. */
export function composeFrame(parent: BuildFrame, local: BuildFrame): BuildFrame {
    const turned = q.rotate(parent.rotation, local.position);
    return {
        position: { x: parent.position.x + turned.x, y: parent.position.y + turned.y, z: parent.position.z + turned.z },
        rotation: q.normalize(q.mul(parent.rotation, local.rotation)),
    };
}

/**
 * The pose a piece takes so its socket `local` (in the piece's frame) lies on the built socket `target`, facing it: the two sockets' +Z
 * point at each other and their +Y agree.
 */
export function mateFrame(local: BuildFrame, target: BuildFrame): BuildFrame {
    const rotation = q.normalize(q.mul(q.mul(target.rotation, HALF_TURN_ABOUT_UP), q.conjugate(local.rotation)));
    const out = q.rotate(rotation, local.position);
    return {
        position: { x: target.position.x - out.x, y: target.position.y - out.y, z: target.position.z - out.z },
        rotation,
    };
}

/** A piece stood on the ground at `point`, along `up` (+Y where none is given), turned `yaw` radians about it. */
export function groundPose(point: Vec3, up: readonly [number, number, number] | null, yaw: number): BuildFrame {
    return { position: { ...point }, rotation: q.normalize(q.mul(standingOn(up), q.axis('y', yaw))) };
}

function distance(a: Vec3, b: Vec3): number {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Bodies this close to the aim count as as near as each other, and the one turned least from the piece it fits to goes first. */
const SAME_PLACE = 1;

/**
 * Every way a held piece fits the built sockets within `reach` of `aim`, the one that puts its body nearest the aim first - so aiming past
 * a floor's edge puts the next floor out there, not on top. Of ways that put it in the same place, the one that keeps it square with the
 * piece it fits to goes first, so a square floor does not come out turned.
 *
 * @param sockets The held piece's sockets, in its own frame.
 * @param centre  The centre of the held piece's body, in its own frame.
 */
export function snapCandidates(sockets: readonly SocketSpec[], centre: Vec3, built: readonly BuiltSocket[], aim: Vec3, reach: number): BuildSnap[] {
    const found: Array<{ snap: BuildSnap; score: number; square: number }> = [];
    for (const target of built) {
        if (distance(target.position, aim) > reach) continue;
        sockets.forEach((socket, index) => {
            if (!socketsFit(socket, target)) return;
            const pose = mateFrame(socket, target);
            const body = composeFrame(pose, { position: centre, rotation: q.create() }).position;
            found.push({ snap: { pose, target, socket: index }, score: distance(body, aim), square: Math.abs(q.dot(pose.rotation, target.pieceRotation)) });
        });
    }
    found.sort((a, b) => (Math.abs(a.score - b.score) > SAME_PLACE ? a.score - b.score : b.square - a.square));
    return found.map((f) => f.snap);
}

/**
 * Where a held piece fits, aiming at `aim`: the first of {@link snapCandidates} that `clear` lets stand (of the first `tries`; the very
 * first when none does or no test is given), so a floor's edge that already holds the next floor offers the wall along it. `turn` steps
 * through the other ways to fit the same built socket - a wall by its other face, a ramp up or down. Null when nothing is in reach.
 */
export function snapPiece(sockets: readonly SocketSpec[], centre: Vec3, built: readonly BuiltSocket[], aim: Vec3, reach: number, turn = 0,
                          clear?: (snap: BuildSnap) => boolean, tries = 12): BuildSnap | null {
    const all = snapCandidates(sockets, centre, built, aim, reach);
    if (all.length === 0) return null;
    let first = all[0]!;
    if (clear) {
        for (let i = 0; i < Math.min(tries, all.length); i++) {
            if (clear(all[i]!)) { first = all[i]!; break; }
        }
    }
    if (!turn) return first;
    const same = all.filter((c) => c.target!.socket === first.target!.socket);
    const start = same.indexOf(first);
    return same[(((start + turn) % same.length) + same.length) % same.length]!;
}

/** The box a piece set down at `pose` would fill, shrunk by its inset: centre, half-extents, turn. */
export function pieceBox(pose: BuildFrame, piece: BuildPieceData): { centre: Vec3; halfExtents: Vec3; rotation: Quat } {
    const centre = composeFrame(pose, { position: piece.centre, rotation: q.create() }).position;
    const shrink = (side: number) => Math.max(0.5, side / 2 - piece.inset);
    return {
        centre,
        halfExtents: { x: shrink(piece.size.x), y: shrink(piece.size.y), z: shrink(piece.size.z) },
        rotation: pose.rotation,
    };
}

/** The piece an entity belongs to (itself, or the nearest {@link BuildPiece} above it), or 0. */
export function pieceOf(world: World, entity: Entity): Entity {
    let at = entity;
    for (let depth = 0; depth < 64 && at; depth++) {
        if (!world.valid(at)) return 0 as Entity;
        if (world.has(at, BuildPiece)) return at;
        at = world.has(at, Parent) ? world.get(at, Parent).entity : 0 as Entity;
    }
    return 0 as Entity;
}

/** The components that make an entity ground: a piece sinks into it rather than being stopped by it. */
const GROUND_COMPONENTS = ['Planet', 'Terrain', 'VoxelTerrain'];

/** Whether an entity is ground - a planet, a terrain - which a piece may sink into, as a foundation does into a slope. */
export function isGround(world: World, entity: Entity): boolean {
    if (!world.valid(entity)) return false;
    for (const name of GROUND_COMPONENTS) {
        const def = getComponent(name);
        if (def && world.has(entity, def)) return true;
    }
    return false;
}

/**
 * What stands in the way of a piece set down at `pose`: each body overlapping its box, named by the piece it belongs to where it is part
 * of one. Ground ({@link isGround}) never does, nor what `ignore` names.
 */
export function pieceBlockers(world: World, queries: Pick<Physics3DQueries, 'overlapBox'>, pose: BuildFrame, piece: BuildPieceData,
                              ignore: ReadonlySet<Entity> = new Set()): Entity[] {
    const box = pieceBox(pose, piece);
    const out = new Set<Entity>();
    for (const hit of queries.overlapBox(box.centre, box.halfExtents, 0, box.rotation)) {
        if (ignore.has(hit.entity) || isGround(world, hit.entity)) continue;
        const owner = pieceOf(world, hit.entity);
        if (owner && world.has(owner, BuildGhost)) continue;
        const named = owner || hit.entity;
        if (!ignore.has(named)) out.add(named);
    }
    return [...out];
}

function ownFrame(world: World, entity: Entity): BuildFrame {
    const t = world.get(entity, Transform);
    return { position: { ...t.position }, rotation: { ...t.rotation } };
}

/** Where a piece stands in the world: its own transform at the root, its world one under a parent. */
export function pieceFrame(world: World, piece: Entity): BuildFrame {
    if (!world.has(piece, Parent)) return ownFrame(world, piece);
    const t = world.get(piece, Transform);
    return { position: { ...t.worldPosition }, rotation: { ...t.worldRotation } };
}

/** A piece's sockets, in the piece's own frame, with the entities they are on. Scale between the piece and a socket stretches its place. */
export function socketsOf(world: World, piece: Entity): Array<SocketSpec & { socket: Entity }> {
    const out: Array<SocketSpec & { socket: Entity }> = [];
    const visit = (entity: Entity, frame: BuildFrame, scale: Vec3) => {
        if (!world.has(entity, Children)) return;
        for (const child of world.get(entity, Children).entities) {
            if (!world.valid(child) || !world.has(child, Transform)) continue;
            const t = world.get(child, Transform);
            const local = { x: t.position.x * scale.x, y: t.position.y * scale.y, z: t.position.z * scale.z };
            const here = composeFrame(frame, { position: local, rotation: t.rotation });
            if (world.has(child, BuildSocket)) {
                const s = world.get(child, BuildSocket);
                out.push({ ...here, kind: s.kind, mates: matesOf(s.kind, s.mates), socket: child });
            }
            visit(child, here, { x: scale.x * t.scale.x, y: scale.y * t.scale.y, z: scale.z * t.scale.z });
        }
    };
    visit(piece, { position: { x: 0, y: 0, z: 0 }, rotation: q.create() }, { x: 1, y: 1, z: 1 });
    return out;
}

/** Every socket of a built piece, in the world's frame. A held ghost's are not among them. */
export function builtSockets(world: World): BuiltSocket[] {
    const out: BuiltSocket[] = [];
    const pieces = new Set<Entity>();
    for (const socket of world.getEntitiesWithComponents([BuildSocket])) {
        const piece = pieceOf(world, socket);
        if (piece && !world.has(piece, BuildGhost)) pieces.add(piece);
    }
    for (const piece of pieces) {
        const frame = pieceFrame(world, piece);
        for (const s of socketsOf(world, piece)) {
            const link = world.get(s.socket, BuildSocket).link;
            out.push({
                ...composeFrame(frame, s), kind: s.kind, mates: s.mates, socket: s.socket, piece, pieceRotation: frame.rotation,
                link: link && world.valid(link) ? link : 0 as Entity,
            });
        }
    }
    return out;
}

function forward(rotation: Quat): Vec3 {
    return q.rotate(rotation, { x: 0, y: 0, z: 1 });
}

/**
 * Joins the sockets of `piece`, standing where it is, to every open built socket each lies on, facing it and fitting it: the one it was
 * set down by, and any others it closes (the last floor of a ring meets two). Answers how many it joined.
 */
export function linkPiece(world: World, piece: Entity, tolerance = 2): number {
    const frame = pieceFrame(world, piece);
    const open = builtSockets(world).filter((s) => s.piece !== piece && !s.link);
    let joined = 0;
    for (const own of socketsOf(world, piece)) {
        if (world.get(own.socket, BuildSocket).link) continue;
        const here = composeFrame(frame, own);
        const facing = forward(here.rotation);
        for (const other of open) {
            if (world.get(other.socket, BuildSocket).link) continue;
            if (distance(here.position, other.position) > tolerance || !socketsFit(own, other)) continue;
            const f = forward(other.rotation);
            if (facing.x * f.x + facing.y * f.y + facing.z * f.z > -0.9) continue;
            world.update(own.socket, BuildSocket, (d) => { d.link = other.socket; });
            world.update(other.socket, BuildSocket, (d) => { d.link = own.socket; });
            joined++;
            break;
        }
    }
    return joined;
}

/** Takes a built piece away, opening the sockets of its neighbours that were joined to it. */
export function removePiece(world: World, piece: Entity, zones?: BuildZones | null): void {
    zones?.delete(pieceZoneId(piece));
    for (const own of socketsOf(world, piece)) {
        const link = world.get(own.socket, BuildSocket).link;
        if (link && world.valid(link) && world.has(link, BuildSocket) && world.get(link, BuildSocket).link === own.socket) {
            world.update(link, BuildSocket, (d) => { d.link = 0 as Entity; });
        }
    }
    world.despawn(piece);
}

/**
 * Where a generated world's zones are kept (worldgen/zones.ts), as much of them as building needs: a piece reserves its footprint there, so
 * plants stay off it. @experimental
 */
export interface BuildZones {
    set(zone: BuildZone): void;
    delete(id: string): void;
}

/** The zone a piece reserves: a turned box at its base, in a generated world's own terms (worldgen ZoneDef). @experimental */
export interface BuildZone {
    id: string;
    kind: string;
    shape: { type: 'rect'; x: number; y: number; z: number; halfX: number; halfZ: number; yaw: number; facing: [number, number, number] };
    falloff: number;
    priority: number;
    excludes: string[];
}

/** The id of the zone a built piece reserves. @experimental */
export function pieceZoneId(piece: Entity): string {
    return `build:${piece}`;
}

/**
 * The zone a piece set at `frame` reserves: its footprint at the base of its box, kept clear of what a generated world places out to
 * `clearance`. Null for a piece that keeps nothing off. @experimental
 */
export function pieceZone(id: string, frame: BuildFrame, piece: BuildPieceData): BuildZone | null {
    const clearance = Math.max(piece.clearance ?? 0, 0);
    if (clearance <= 0) return null;
    const base = composeFrame(frame, { position: { x: piece.centre.x, y: piece.centre.y - piece.size.y / 2, z: piece.centre.z }, rotation: { w: 1, x: 0, y: 0, z: 0 } }).position;
    const ax = q.rotate(frame.rotation, { x: 1, y: 0, z: 0 });
    return {
        id, kind: 'building',
        shape: { type: 'rect', x: base.x, y: base.y, z: base.z, halfX: piece.size.x / 2, halfZ: piece.size.z / 2, yaw: Math.atan2(ax.z, ax.x), facing: [ax.x, ax.y, ax.z] },
        falloff: clearance, priority: 10, excludes: ['*'],
    };
}

/** What a {@link Builder} asks of the physics world: the clear test, and the ground under a footing. @experimental */
export type BuildQueries = Pick<Physics3DQueries, 'overlapBox'> & Partial<Pick<Physics3DQueries, 'raycastAll'>>;

/** How a piece's footing meets the ground under it. @experimental */
export interface BuildFooting {
    /** How far up from the aim its base goes: to the highest ground under its footprint. */
    lift: number;
    /** How far below its base the lowest ground under its footprint lies: what its footing has to reach down. */
    drop: number;
    /** The ground was found under every part of its footprint and falls no further than its footing reaches. */
    fits: boolean;
}

/**
 * Where a piece stands on uneven ground, from the heights of the ground under its footprint (along up, from the aim; null where there is
 * none, over a cliff's edge): its base at the highest, so no ground comes up through it, and its footing reaching down to the lowest.
 * @experimental
 */
export function footingOn(heights: readonly (number | null)[], footing: number): BuildFooting {
    const found = heights.filter((h): h is number => h !== null);
    if (found.length === 0) return { lift: 0, drop: 0, fits: false };
    const lift = Math.max(...found);
    const drop = lift - Math.min(...found);
    return { lift, drop, fits: found.length === heights.length && drop <= footing };
}

/** Where under a footprint the ground is read: its corners, the middles of its sides and its centre, in the piece's own frame. */
function footprintSamples(piece: BuildPieceData): Vec3[] {
    const hx = piece.size.x / 2, hz = piece.size.z / 2, out: Vec3[] = [];
    for (const x of [-hx, 0, hx]) for (const z of [-hz, 0, hz]) out.push({ x: piece.centre.x + x, y: 0, z: piece.centre.z + z });
    return out;
}

/** What a {@link Builder} aimed at: where the held piece would go, and whether it may. @experimental */
export interface BuildAim {
    snap: BuildSnap;
    /** Nothing is in the way. */
    clear: boolean;
    /** What is in the way, by piece where it belongs to one. */
    blockers: Entity[];
    /** How its footing met the ground, for a piece with a footing stood on the ground. */
    footing?: BuildFooting;
}

/** How a {@link Builder} aims. */
export interface BuildAimOptions {
    /** Up at the aim; the world's gravity field, else +Y, when not given. */
    up?: readonly [number, number, number];
    /** The ground aimed at, which a piece may sink into. */
    ground?: Entity;
    /** How far from the aim a built socket may be to fit to, world units. */
    reach?: number;
}

/** How a {@link Builder} shows what it holds. */
export interface BuilderOptions {
    /** Optional side-effect-free game rule checked on a clear preview and again before spawning. Charge costs only after place() succeeds. */
    canPlace?: () => boolean;
    /** The tint of a piece that may go where it is aimed; its alpha is how see-through. */
    clearTint?: { r: number; g: number; b: number; a: number };
    /** The tint of one that may not. */
    blockedTint?: { r: number; g: number; b: number; a: number };
    /** A turn of a piece stood on the ground, radians. */
    turnStep?: number;
    /** The zones of the generated world built on (`WorldGens.zones()`): a piece set down reserves its footprint there. None leaves the world as it is. */
    zones?: () => BuildZones | null;
}

/** What a held copy goes without: its body, and the soil banked round it, which belongs to where it is set down. */
const PLACED_PARTS = /(Collider3D|RigidBody3D|CharacterController3D|Joint3D|Hitboxes|Breakable|GroundSkirt)$/;

/**
 * A build mode's loop: {@link hold} a piece, {@link aim} it every frame at where the player points, {@link turn} it, {@link place} it.
 * What it holds is a see-through copy without a body; what it places is the prefab itself, with its sockets joined to the ones it landed
 * on. @experimental
 */
export class Builder {
    private request_ = 0;
    private prepared_: PreparedSpawnable | null = null;
    private ghost_: Entity = 0 as Entity;
    private piece_: BuildPieceData | null = null;
    private sockets_: SocketSpec[] = [];
    private turn_ = 0;
    private last_: BuildAim | null = null;
    private readonly clearTint_: { r: number; g: number; b: number; a: number };
    private readonly blockedTint_: { r: number; g: number; b: number; a: number };
    private readonly turnStep_: number;
    private readonly zones_: (() => BuildZones | null) | null;
    private readonly canPlace_: BuilderOptions['canPlace'];

    constructor(private readonly world_: World, private readonly prefabs_: PrefabServer,
                private readonly queries_: () => BuildQueries | null,
                options: BuilderOptions = {}) {
        this.clearTint_ = options.clearTint ?? { r: 0.45, g: 1, b: 0.6, a: 0.45 };
        this.blockedTint_ = options.blockedTint ?? { r: 1, g: 0.3, b: 0.25, a: 0.45 };
        this.turnStep_ = options.turnStep ?? Math.PI / 12;
        this.zones_ = options.zones ?? null;
        this.canPlace_ = options.canPlace;
    }

    /** The see-through copy of what is held, or 0. */
    get ghost(): Entity { return this.ghost_; }

    /** What the last aim found, or null. */
    get aimed(): BuildAim | null { return this.last_; }

    /** Takes up a piece by its prefab: loads it, and shows a copy of it (hidden until aimed). Lets go of what was held. */
    async hold(prefab: string): Promise<void> {
        this.drop();
        const request = this.request_;
        const prepared = await this.prefabs_.prepare(prefab);
        // A new pick or leaving build mode can overtake a slow asset load.
        if (request !== this.request_) {
            prepared.release();
            return;
        }
        this.prepared_ = prepared;
        const { root, entities } = prepared.spawn({ scene: false });
        const world = this.world_;
        if (!world.has(root, BuildPiece)) {
            world.despawn(root);
            this.drop();
            throw new Error(`${prefab} is not a piece to build with: its root has no BuildPiece`);
        }
        for (const entity of entities.values()) {
            for (const name of world.getComponentTypes(entity)) {
                if (!PLACED_PARTS.test(name)) continue;
                const def = getComponent(name);
                if (def && world.has(entity, def)) world.remove(entity, def);
            }
        }
        world.insert(root, BuildGhost, { blocked: false });
        this.ghost_ = root;
        this.piece_ = { ...world.get(root, BuildPiece) };
        this.sockets_ = socketsOf(world, root);
        this.turn_ = 0;
        world.setEntitySelfActive(root, false);
    }

    /** Steps the held piece's turn: the next socket to fit by, or a further turn on the ground. */
    turn(steps = 1): void { this.turn_ += steps; }

    /** Aim at a point and check placement. Pass null on a ray miss to hide the preview and discard its last placement. */
    aim(point: Vec3 | null, options: BuildAimOptions = {}): BuildAim | null {
        const world = this.world_;
        const piece = this.piece_;
        if (!this.ghost_ || !piece) return null;
        if (!point) return this.clearAim_();
        const up = options.up ?? gravityAt(world, point.x, point.y, point.z)?.up ?? null;
        const reach = options.reach ?? Math.max(piece.size.x, piece.size.z);
        const ignore = new Set<Entity>();
        if (options.ground) ignore.add(options.ground);
        const queries = this.queries_();
        const blockersAt = (pose: BuildFrame) => (queries ? pieceBlockers(world, queries, pose, piece, ignore) : []);
        const snap = snapPiece(this.sockets_, piece.centre, builtSockets(world), point, reach, this.turn_, (c) => blockersAt(c.pose).length === 0)
            ?? (piece.grounded ? { pose: groundPose(point, up, this.turn_ * this.turnStep_), target: null, socket: -1 } : null);
        if (!snap) return this.clearAim_();
        const footing = !snap.target && piece.footing > 0 ? this.footing_(snap.pose, piece, queries) : null;
        if (footing) {
            const lift = q.rotate(snap.pose.rotation, { x: 0, y: footing.lift, z: 0 });
            snap.pose.position = { x: snap.pose.position.x + lift.x, y: snap.pose.position.y + lift.y, z: snap.pose.position.z + lift.z };
        }
        const blockers = blockersAt(snap.pose);
        const clear = blockers.length === 0 && (footing?.fits ?? true) && (this.canPlace_?.() ?? true);
        const aim: BuildAim = { snap, clear, blockers, ...(footing ? { footing } : {}) };
        world.update(this.ghost_, Transform, (t) => { t.position = { ...snap.pose.position }; t.rotation = { ...snap.pose.rotation }; });
        world.update(this.ghost_, BuildGhost, (g) => { g.blocked = !aim.clear; });
        this.tint_(aim.clear ? this.clearTint_ : this.blockedTint_);
        world.setEntitySelfActive(this.ghost_, true);
        this.last_ = aim;
        return aim;
    }

    /** The ground under a piece stood at `pose`: read straight down its up at each sample of its footprint, the nearest ground on each line. */
    private footing_(pose: BuildFrame, piece: BuildPieceData, queries: BuildQueries | null): BuildFooting {
        const up = q.rotate(pose.rotation, { x: 0, y: 1, z: 0 });
        const reach = piece.footing + piece.size.y;
        const heights = footprintSamples(piece).map((local) => {
            if (!queries?.raycastAll) return 0;
            const at = composeFrame(pose, { position: local, rotation: q.create() }).position;
            const from = { x: at.x + up.x * reach, y: at.y + up.y * reach, z: at.z + up.z * reach };
            const hit = queries.raycastAll(from, { x: -up.x * reach * 2, y: -up.y * reach * 2, z: -up.z * reach * 2 })
                .find((h) => isGround(this.world_, h.entity));
            return hit ? reach - hit.fraction * reach * 2 : null;
        });
        return footingOn(heights, piece.footing);
    }

    private clearAim_(): null {
        this.world_.setEntitySelfActive(this.ghost_, false);
        this.last_ = null;
        return null;
    }

    /** Sets the held piece down where it was last aimed, if it may go there: the real piece, joined to its neighbours. Holds on to it, to place again. */
    place(): Entity | null {
        const aim = this.last_;
        if (!this.prepared_ || !aim || !aim.clear) return null;
        if (this.canPlace_ && !this.canPlace_()) {
            this.last_ = { ...aim, clear: false };
            this.world_.update(this.ghost_, BuildGhost, (g) => { g.blocked = true; });
            this.tint_(this.blockedTint_);
            return null;
        }
        const { root } = this.prepared_.spawn();
        this.world_.update(root, Transform, (t) => { t.position = { ...aim.snap.pose.position }; t.rotation = { ...aim.snap.pose.rotation }; });
        linkPiece(this.world_, root);
        this.reserve(root, aim.snap);
        this.clearAim_();
        return root;
    }

    /** Takes `piece` down, and the ground it reserved with it. */
    remove(piece: Entity): void {
        removePiece(this.world_, piece, this.zones_?.() ?? null);
        // The previous socket or blocker may no longer exist.
        if (this.last_) this.clearAim_();
    }

    /** Reserves a set-down piece's footprint in the world's zones, so what a generated world places stays off it. */
    private reserve(root: Entity, snap: BuildSnap): void {
        const zones = this.zones_?.();
        const piece = this.piece_;
        if (!zones || !piece) return;
        const zone = pieceZone(pieceZoneId(root), snap.pose, piece);
        if (zone) zones.set(zone);
    }

    /** Lets go of what is held. */
    drop(): void {
        this.request_++;
        if (this.ghost_ && this.world_.valid(this.ghost_)) this.world_.despawn(this.ghost_);
        this.ghost_ = 0 as Entity;
        this.prepared_?.release();
        this.prepared_ = null;
        this.piece_ = null;
        this.sockets_ = [];
        this.last_ = null;
    }

    private tint_(tint: { r: number; g: number; b: number; a: number }): void {
        const world = this.world_;
        const visit = (entity: Entity) => {
            if (world.has(entity, MeshRenderer)) {
                world.update(entity, MeshRenderer, (m) => { m.color = { ...tint }; m.opaque = false; m.castShadows = false; });
            }
            if (world.has(entity, Children)) for (const child of world.get(entity, Children).entities) visit(child);
        };
        visit(this.ghost_);
    }
}
