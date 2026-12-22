// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    building.ts
 * @brief   Snap-together building from prefab pieces with sockets.
 *
 * The solver functions are pure; {@link Builder} is the per-frame build-mode loop over them. On a planet a grounded
 * piece stands along the local up, and a fitted piece takes its neighbour's up, so a base stays square to its
 * foundation.
 */
import { getComponent, Transform, Children, MeshRenderer, Parent } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity, Quat, Vec3 } from '../types';
import { q } from '../math/quat';
import { worldUnitScale } from '../ecs/worldUnits';
import { standingOn } from './movement';
import { gravityAt } from '../physics3d/gravityField';
import type { Physics3DQueries } from '../physics3d/Physics3DQueries';
import type { PrefabServer, PreparedSpawnable } from '../prefab/prefabServer';
import type { BuildClient, BuildVerdict } from './buildAuthority';
import { buildIndexOf } from './buildIndex';
import { keepPieceZones, pieceZoneId, type BuildZones } from './pieceZones';
import {
    BuildGhost, BuildPiece, BuildSocket, composeFrame, pieceBox, pieceFrame, pieceOf, socketsOf,
    type BuildFrame, type BuildPieceData, type BuiltSocket, type SocketSpec,
} from './buildPiece';

export {
    BuildGhost, BuildPiece, BuildSocket, composeFrame, matesOf, pieceBox, pieceFrame, pieceOf, socketsOf,
    type BuildFrame, type BuildPieceData, type BuildSocketData, type BuiltSocket, type SocketSpec,
} from './buildPiece';
export { pieceZone, pieceZoneId, type BuildZone, type BuildZones } from './pieceZones';

/** `target` is null for a piece stood on the ground. */
export interface BuildSnap {
    pose: BuildFrame;
    target: BuiltSocket | null;
    /** Index of the held piece's socket lying on the target; -1 on the ground. */
    socket: number;
}

const HALF_TURN_ABOUT_UP: Quat = { w: 0, x: 0, y: 1, z: 0 };

/** Each must name the other's kind among its mates. */
export function socketsFit(a: Pick<SocketSpec, 'kind' | 'mates'>, b: Pick<SocketSpec, 'kind' | 'mates'>): boolean {
    const am = a.mates.length > 0 ? a.mates : [a.kind];
    const bm = b.mates.length > 0 ? b.mates : [b.kind];
    return am.includes(b.kind) && bm.includes(a.kind);
}

/** The piece pose that lays its socket `local` on `target`: their +Z point at each other and their +Y agree. */
export function mateFrame(local: BuildFrame, target: BuildFrame): BuildFrame {
    const rotation = q.normalize(q.mul(q.mul(target.rotation, HALF_TURN_ABOUT_UP), q.conjugate(local.rotation)));
    const out = q.rotate(rotation, local.position);
    return {
        position: { x: target.position.x - out.x, y: target.position.y - out.y, z: target.position.z - out.z },
        rotation,
    };
}

/** `up` defaults to +Y; `yaw` is radians about it. */
export function groundPose(point: Vec3, up: readonly [number, number, number] | null, yaw: number): BuildFrame {
    return { position: { ...point }, rotation: q.normalize(q.mul(standingOn(up), q.axis('y', yaw))) };
}

/** A pose moved along its own up. */
export function raised(pose: BuildFrame, by: number): BuildFrame {
    return composeFrame(pose, { position: { x: 0, y: by, z: 0 }, rotation: q.create() });
}

function distance(a: Vec3, b: Vec3): number {
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Candidates whose bodies are within this, at reference scale, of each other's aim distance tie, and squareness breaks the tie. */
const SAME_PLACE = 1;

/**
 * Every fit to built sockets within `reach` of `aim`, body nearest the aim first, so aiming past a floor edge puts
 * the next floor out there rather than on top. Ties prefer staying square with the target piece.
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
    const same = SAME_PLACE * worldUnitScale();
    found.sort((a, b) => (Math.abs(a.score - b.score) > same ? a.score - b.score : b.square - a.square));
    return found.map((f) => f.snap);
}

/**
 * The first of the first `tries` {@link snapCandidates} that `clear` accepts (else the first), so a floor edge already
 * holding a floor offers the wall. `turn` cycles other fits to the same socket (a wall's other face, a ramp up or
 * down). Null when nothing is in reach.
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

const GROUND_COMPONENTS = ['Planet', 'Terrain', 'VoxelTerrain'];

/** Ground never blocks: a piece may sink into it, as a foundation does into a slope. */
export function isGround(world: World, entity: Entity): boolean {
    if (!world.valid(entity)) return false;
    for (const name of GROUND_COMPONENTS) {
        const def = getComponent(name);
        if (def && world.has(entity, def)) return true;
    }
    return false;
}

/** Bodies overlapping the piece's box, reported by their owning piece where they have one. Skips ground and `ignore`. */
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

/** Every built socket, in the world frame, excluding ghosts. Costs the whole base: {@link socketsNear} asks about a place. */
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

/** The {@link builtSockets} within `reach` of `point`, read off a grid kept up to date with the world. @experimental */
export function socketsNear(world: World, point: Vec3, reach: number): BuiltSocket[] {
    return buildIndexOf(world).near(point, reach);
}

function forward(rotation: Quat): Vec3 {
    return q.rotate(rotation, { x: 0, y: 0, z: 1 });
}

/**
 * Joins each of `piece`'s sockets to an open built socket it lies on, faces and fits, including extra ones it closes
 * (the last floor of a ring meets two). Returns how many it joined.
 */
export function linkPiece(world: World, piece: Entity, tolerance = 2 * worldUnitScale()): number {
    const frame = pieceFrame(world, piece);
    let joined = 0;
    for (const own of socketsOf(world, piece)) {
        if (world.get(own.socket, BuildSocket).link) continue;
        const here = composeFrame(frame, own);
        const facing = forward(here.rotation);
        for (const other of socketsNear(world, here.position, tolerance)) {
            if (other.piece === piece || other.link || !socketsFit(own, other)) continue;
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

/**
 * The fit a pose is at, squared up exactly, or null where none of its sockets meets a built one. What a pose from
 * somewhere else (a player's machine, a save) is worth.
 */
export function fitAt(world: World, sockets: readonly SocketSpec[], pose: BuildFrame, tolerance = 2 * worldUnitScale()): BuildSnap | null {
    let best: BuildSnap | null = null, nearest = Infinity;
    const same = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
    const up = { x: 0, y: 1, z: 0 };
    sockets.forEach((socket, index) => {
        const here = composeFrame(pose, socket);
        for (const target of socketsNear(world, here.position, tolerance)) {
            const away = distance(here.position, target.position);
            if (away >= nearest || !socketsFit(socket, target)) continue;
            if (same(forward(here.rotation), forward(target.rotation)) > -0.99) continue;
            if (same(q.rotate(here.rotation, up), q.rotate(target.rotation, up)) < 0.99) continue;
            nearest = away;
            best = { pose: mateFrame(socket, target), target, socket: index };
        }
    });
    return best;
}

/**
 * Puts a new piece at a world pose and joins its sockets. Fitted to `beside` it hangs under the same parent, so what is
 * built on something that moves goes with it.
 */
export function setPieceDown(world: World, piece: Entity, pose: BuildFrame, beside: Entity = 0 as Entity): void {
    const parent = beside && world.has(beside, Parent) ? world.get(beside, Parent).entity : 0 as Entity;
    let local = pose;
    if (parent && world.trySetParent(piece, parent)) {
        const t = world.get(parent, Transform), back = q.conjugate(t.worldRotation);
        const from = q.rotate(back, { x: pose.position.x - t.worldPosition.x, y: pose.position.y - t.worldPosition.y, z: pose.position.z - t.worldPosition.z });
        const s = t.worldScale;
        local = { position: { x: from.x / (s.x || 1), y: from.y / (s.y || 1), z: from.z / (s.z || 1) }, rotation: q.normalize(q.mul(back, pose.rotation)) };
    }
    world.update(piece, Transform, (t) => { t.position = { ...local.position }; t.rotation = { ...local.rotation }; });
    if (parent) world.ensureTransformsComposed();
    linkPiece(world, piece);
}

/** Despawns a piece and reopens the neighbour sockets joined to it. */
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

/** `raycastAll` finds the ground, and `syncBodies` a piece set down in this same frame. @experimental */
export type BuildQueries = Pick<Physics3DQueries, 'overlapBox'> & Partial<Pick<Physics3DQueries, 'raycastAll' | 'syncBodies'>>;

/** @experimental */
export interface BuildFooting {
    /** Rise from the aim to the highest ground under the footprint. */
    lift: number;
    /** Depth from the base to the lowest ground under the footprint. */
    drop: number;
    /** Ground was found under every sample and drops no further than the footing reaches. */
    fits: boolean;
}

/**
 * `heights` are ground heights along up from the aim, null where there is none (over a cliff). The base goes to the
 * highest so no ground pokes through, and the footing reaches down to the lowest.
 * @experimental
 */
export function footingOn(heights: readonly (number | null)[], footing: number): BuildFooting {
    const found = heights.filter((h): h is number => h !== null);
    if (found.length === 0) return { lift: 0, drop: 0, fits: false };
    const lift = Math.max(...found);
    const drop = lift - Math.min(...found);
    return { lift, drop, fits: found.length === heights.length && drop <= footing };
}

/** Casts down the piece's up at each footprint sample and takes the first ground hit. */
export function footingAt(world: World, pose: BuildFrame, piece: BuildPieceData, queries: BuildQueries | null): BuildFooting {
    const up = q.rotate(pose.rotation, { x: 0, y: 1, z: 0 });
    const reach = piece.footing + piece.size.y;
    const heights = footprintSamples(piece).map((local) => {
        if (!queries?.raycastAll) return 0;
        const at = composeFrame(pose, { position: local, rotation: q.create() }).position;
        const from = { x: at.x + up.x * reach, y: at.y + up.y * reach, z: at.z + up.z * reach };
        const hit = queries.raycastAll(from, { x: -up.x * reach * 2, y: -up.y * reach * 2, z: -up.z * reach * 2 })
            .find((h) => isGround(world, h.entity));
        return hit ? reach - hit.fraction * reach * 2 : null;
    });
    return footingOn(heights, piece.footing);
}

/** Corners, edge midpoints and centre of the footprint, in the piece's frame. */
function footprintSamples(piece: BuildPieceData): Vec3[] {
    const hx = piece.size.x / 2, hz = piece.size.z / 2, out: Vec3[] = [];
    for (const x of [-hx, 0, hx]) for (const z of [-hz, 0, hz]) out.push({ x: piece.centre.x + x, y: 0, z: piece.centre.z + z });
    return out;
}

/** @experimental */
export interface BuildAim {
    snap: BuildSnap;
    clear: boolean;
    /** Reported by owning piece where there is one. */
    blockers: Entity[];
    /** Only for a piece with a footing stood on the ground. */
    footing?: BuildFooting;
}

export interface BuildAimOptions {
    /** Defaults to the gravity field's up, else +Y. */
    up?: readonly [number, number, number];
    /** Ground the piece may sink into. */
    ground?: Entity;
    /** Max distance from the aim to a built socket, world units. */
    reach?: number;
}

export interface BuilderOptions {
    /** Side-effect-free game rule, checked on a clear preview and again before spawning. Charge costs only after place() succeeds. */
    canPlace?: () => boolean;
    /** Preview tint where placement is allowed; alpha is opacity. */
    clearTint?: { r: number; g: number; b: number; a: number };
    blockedTint?: { r: number; g: number; b: number; a: number };
    /** Radians per turn for a piece stood on the ground. */
    turnStep?: number;
    /** `WorldGens.zones()`: the base keeps its ground clear there, as {@link keepPieceZones} does. Absent leaves the world untouched. */
    zones?: () => BuildZones | null;
}

/** Stripped from the preview: physics bodies, and the ground skirt that belongs to where the piece is set down. */
const PLACED_PARTS = /(Collider3D|RigidBody3D|CharacterController3D|Joint3D|Hitboxes|Breakable|GroundSkirt)$/;

/**
 * Build-mode loop: {@link hold} a piece, {@link aim} it each frame, {@link turn} it, {@link place} it. The preview is
 * a see-through copy without a body; placing spawns the real prefab with its sockets joined. @experimental
 */
export class Builder {
    private request_ = 0;
    private key_ = '';
    private prepared_: PreparedSpawnable | null = null;
    private ghost_: Entity = 0 as Entity;
    private piece_: BuildPieceData | null = null;
    private sockets_: SocketSpec[] = [];
    private turn_ = 0;
    private last_: BuildAim | null = null;
    private readonly clearTint_: { r: number; g: number; b: number; a: number };
    private readonly blockedTint_: { r: number; g: number; b: number; a: number };
    private readonly turnStep_: number;
    private readonly canPlace_: BuilderOptions['canPlace'];

    constructor(private readonly world_: World, private readonly prefabs_: PrefabServer,
                private readonly queries_: () => BuildQueries | null,
                options: BuilderOptions = {}) {
        this.clearTint_ = options.clearTint ?? { r: 0.45, g: 1, b: 0.6, a: 0.45 };
        this.blockedTint_ = options.blockedTint ?? { r: 1, g: 0.3, b: 0.25, a: 0.45 };
        this.turnStep_ = options.turnStep ?? Math.PI / 12;
        if (options.zones) keepPieceZones(world_, options.zones);
        this.canPlace_ = options.canPlace;
    }

    /** The preview entity, or 0. */
    get ghost(): Entity { return this.ghost_; }

    get aimed(): BuildAim | null { return this.last_; }

    /** Drops what was held, loads `prefab` and spawns its preview, hidden until aimed. */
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
        this.key_ = prefab;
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

    /** Cycles the next socket fit, or turns a grounded piece by `turnStep`. */
    turn(steps = 1): void { this.turn_ += steps; }

    /** Pass null on a ray miss to hide the preview and discard its last placement. */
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
        queries?.syncBodies?.();
        const blockersAt = (pose: BuildFrame) => (queries ? pieceBlockers(world, queries, pose, piece, ignore) : []);
        const snap = snapPiece(this.sockets_, piece.centre, socketsNear(world, point, reach), point, reach, this.turn_, (c) => blockersAt(c.pose).length === 0)
            ?? (piece.grounded ? { pose: groundPose(point, up, this.turn_ * this.turnStep_), target: null, socket: -1 } : null);
        if (!snap) return this.clearAim_();
        const footing = !snap.target && piece.footing > 0 ? footingAt(world, snap.pose, piece, queries) : null;
        if (footing) {
            snap.pose = raised(snap.pose, footing.lift);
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

    private clearAim_(): null {
        this.world_.setEntitySelfActive(this.ghost_, false);
        this.last_ = null;
        return null;
    }

    /** Spawns the real piece at the last clear aim and joins its sockets. Keeps holding the piece to place again. */
    place(): Entity | null {
        const aim = this.allowed_();
        if (!aim) return null;
        const { root } = this.prepared_!.spawn();
        setPieceDown(this.world_, root, aim.snap.pose, aim.snap.target?.piece);
        this.clearAim_();
        return root;
    }

    /**
     * Asks a server for the aimed piece instead of setting it down here, where the player only sees what the server
     * keeps. Null when the aim is not clear. Keeps holding the piece.
     */
    send(client: Pick<BuildClient, 'place'>): Promise<BuildVerdict> | null {
        const aim = this.allowed_();
        if (!aim) return null;
        const answer = client.place(this.key_, aim.snap.pose, aim.snap.target?.piece);
        this.clearAim_();
        return answer;
    }

    /** The last aim if it is clear and the game's rule still holds; tints the preview when it no longer does. */
    private allowed_(): BuildAim | null {
        const aim = this.last_;
        if (!this.prepared_ || !aim || !aim.clear) return null;
        if (!this.canPlace_ || this.canPlace_()) return aim;
        this.last_ = { ...aim, clear: false };
        this.world_.update(this.ghost_, BuildGhost, (g) => { g.blocked = true; });
        this.tint_(this.blockedTint_);
        return null;
    }

    /** Also releases the zone it reserved. */
    remove(piece: Entity): void {
        removePiece(this.world_, piece);
        // The previous socket or blocker may no longer exist.
        if (this.last_) this.clearAim_();
    }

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
