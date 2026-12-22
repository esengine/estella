// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    buildAuthority.ts
 * @brief   Building in a game with a server: a client asks, the server decides, and the piece reaches everyone as any
 *          other replicated entity.
 *
 * A client sends which piece and where. The server finds the fit again from its own base, so what it sets down is what
 * it checked, and of two players after one spot the second is told no. The connection is only typed here: a
 * `ReplicationServer` and a `ReplicationClient` are handed in as they are.
 */
import { BuildPiece, composeFrame, pieceFrame, pieceOf, socketsOf, type BuildFrame, type BuildPieceData, type SocketSpec } from './buildPiece';
import { fitAt, footingAt, linkPiece, pieceBlockers, raised, removePiece, setPieceDown, type BuildQueries, type BuildSnap } from './building';
import { getComponent } from '../ecs/component';
import type { World } from '../ecs/world';
import { worldUnitScale } from '../ecs/worldUnits';
import { q } from '../math/quat';
import { gravityAt } from '../physics3d/gravityField';
import type { PrefabServer, PreparedSpawnable } from '../prefab/prefabServer';
import type { Entity, Quat, Vec3 } from '../types';

const PLACE = 'build:place', REMOVE = 'build:remove', ANSWER = 'build:answer';

/**
 * Why a server said no: it has no such piece; nothing there for it to fit or stand on; something is in the way; the
 * game's own rule; its physics is still loading; the piece to remove is gone; no answer came.
 * @experimental
 */
export type BuildRefusal = 'unknown-piece' | 'no-fit' | 'blocked' | 'not-allowed' | 'not-ready' | 'gone' | 'lost';

/** @experimental */
export type BuildVerdict = { ok: true } | { ok: false; reason: BuildRefusal };

/** What a player wants set down, as the server worked it out. @experimental */
export interface BuildPlacement {
    /** The piece's prefab. */
    key: string;
    /** In the world, squared up to the socket it fits. */
    pose: BuildFrame;
    /** The built piece it fits to, or 0 on the ground. */
    beside: Entity;
}

/** @experimental */
export interface BuildCatalogEntry {
    readonly prepared: PreparedSpawnable;
    readonly piece: BuildPieceData;
    readonly sockets: readonly SocketSpec[];
}

/** The pieces a game builds with, by prefab, loaded so each spawns at once. @experimental */
export class BuildCatalog {
    private readonly entries_ = new Map<string, BuildCatalogEntry>();

    private constructor(private readonly world_: World) {}

    static async load(world: World, prefabs: PrefabServer, keys: Iterable<string>): Promise<BuildCatalog> {
        const catalog = new BuildCatalog(world);
        try {
            for (const key of keys) {
                const prepared = await prefabs.prepare(key);
                const { root } = prepared.spawn({ scene: false });
                const piece = world.has(root, BuildPiece) ? { ...world.get(root, BuildPiece) } : null;
                const sockets = piece ? socketsOf(world, root) : [];
                world.despawn(root);
                if (!piece) {
                    prepared.release();
                    throw new Error(`${key} is not a piece to build with: its root has no BuildPiece`);
                }
                catalog.entries_.set(key, { prepared, piece, sockets });
            }
        } catch (error) {
            catalog.release();
            throw error;
        }
        return catalog;
    }

    get keys(): readonly string[] { return [...this.entries_.keys()]; }

    get(key: string): BuildCatalogEntry | undefined { return this.entries_.get(key); }

    /**
     * Builds a piece on an entity that is there already. This is a ghost's construction
     * (`registerReplicationArchetype(key, catalog.builder(key))`), and what a saved piece needs before its state.
     */
    builder(key: string): (world: World, entity: Entity) => void {
        return (world, entity) => {
            const entry = this.entries_.get(key);
            if (!entry || world !== this.world_) throw new Error(`no piece ${key} was loaded for this world`);
            entry.prepared.spawn({ onto: entity, scene: false });
        };
    }

    release(): void {
        for (const { prepared } of this.entries_.values()) prepared.release();
        this.entries_.clear();
    }
}

/** The part of a `ReplicationServer` building uses. @experimental */
export interface BuildServerLink {
    onMessage(type: string, handler: (connectionId: number, data: unknown) => void): () => void;
    message(connectionId: number, type: string, data?: unknown): boolean;
    entityOf(netId: number): Entity | undefined;
}

/** The part of a `ReplicationClient` building uses. @experimental */
export interface BuildClientLink {
    message(type: string, data?: unknown): boolean;
    onMessage(type: string, handler: (data: unknown) => void): () => void;
}

/** @experimental */
export interface BuildServerOptions {
    /** The world's `Physics3D` queries. While they are null nothing can be set down: what is in the way is unknown. */
    queries: () => BuildQueries | null;
    /** The game's rule, asked last: distance, cost, ownership. Take the cost in `onPlaced`. */
    canPlace?: (player: number, placement: BuildPlacement) => boolean;
    canRemove?: (player: number, piece: Entity) => boolean;
    onPlaced?: (piece: Entity, player: number, placement: BuildPlacement) => void;
    /** Before the piece goes. */
    onRemoved?: (piece: Entity, player: number) => void;
}

const isNumbers = (value: unknown, count: number): value is number[] =>
    Array.isArray(value) && value.length === count && value.every((v) => typeof v === 'number' && Number.isFinite(v));

/** Decides what is built. Made where the world is owned: a dedicated server, or the player who hosts. @experimental */
export class BuildServer {
    private readonly off_: Array<() => void>;

    constructor(private readonly world_: World, private readonly link_: BuildServerLink,
                private readonly catalog_: BuildCatalog, private readonly options_: BuildServerOptions) {
        this.off_ = [
            link_.onMessage(PLACE, (player, data) => this.answer_(player, data, (d) => {
                const { key, at, turn, beside } = d;
                if (typeof key !== 'string' || !isNumbers(at, 3) || !isNumbers(turn, 4)) return { ok: false, reason: 'no-fit' };
                let pose: BuildFrame = { position: { x: at[0]!, y: at[1]!, z: at[2]! }, rotation: q.normalize({ x: turn[0]!, y: turn[1]!, z: turn[2]!, w: turn[3]! }) };
                if (beside) {
                    const piece = this.pieceNamed_(beside);
                    if (!piece) return { ok: false, reason: 'no-fit' };
                    this.world_.ensureTransformsComposed();
                    pose = composeFrame(pieceFrame(this.world_, piece), pose);
                }
                return this.place(player, key, pose);
            })),
            link_.onMessage(REMOVE, (player, data) => this.answer_(player, data, (d) => {
                const piece = this.pieceNamed_(d.piece);
                return piece ? this.remove(player, piece) : { ok: false, reason: 'gone' };
            })),
        ];
    }

    dispose(): void {
        for (const off of this.off_) off();
    }

    /** Also how a player on the server's own machine builds. `pose` is the world's; the fit is found again from it. */
    place(player: number, key: string, pose: BuildFrame): BuildVerdict {
        const refuse = (reason: BuildRefusal): BuildVerdict => ({ ok: false, reason });
        const world = this.world_, entry = this.catalog_.get(key);
        if (!entry) return refuse('unknown-piece');
        const queries = this.options_.queries();
        if (!queries) return refuse('not-ready');
        // Another request of this same frame may have set a piece down that has no body yet.
        queries.syncBodies?.();
        const snap = fitAt(world, entry.sockets, pose) ?? this.stood_(pose, entry.piece, queries);
        if (!snap) return refuse('no-fit');
        if (pieceBlockers(world, queries, snap.pose, entry.piece).length > 0) return refuse('blocked');
        const placement: BuildPlacement = { key, pose: snap.pose, beside: snap.target?.piece ?? 0 as Entity };
        if (this.options_.canPlace && !this.options_.canPlace(player, placement)) return refuse('not-allowed');
        const { root } = entry.prepared.spawn();
        setPieceDown(world, root, snap.pose, placement.beside);
        const replicated = getComponent('Replicated');
        if (replicated) world.insert(root, replicated, { owner: 0, archetype: key });
        this.options_.onPlaced?.(root, player, placement);
        return { ok: true };
    }

    remove(player: number, piece: Entity): BuildVerdict {
        const world = this.world_;
        if (!world.valid(piece) || pieceOf(world, piece) !== piece) return { ok: false, reason: 'gone' };
        if (this.options_.canRemove && !this.options_.canRemove(player, piece)) return { ok: false, reason: 'not-allowed' };
        this.options_.onRemoved?.(piece, player);
        removePiece(world, piece);
        return { ok: true };
    }

    /** Joins the sockets of pieces that came some other way, with a scene or from a save. */
    adopt(): void {
        this.world_.ensureTransformsComposed();
        for (const piece of this.world_.getEntitiesWithComponents([BuildPiece])) linkPiece(this.world_, piece);
    }

    /** The pose if the piece may stand there by itself: upright, with something under it. */
    private stood_(pose: BuildFrame, piece: BuildPieceData, queries: BuildQueries): BuildSnap | null {
        if (!piece.grounded) return null;
        const { x, y, z } = pose.position;
        const up = gravityAt(this.world_, x, y, z)?.up ?? [0, 1, 0];
        const own = q.rotate(pose.rotation, { x: 0, y: 1, z: 0 });
        if (own.x * up[0] + own.y * up[1] + own.z * up[2] < 0.999) return null;
        const snap: BuildSnap = { pose, target: null, socket: -1 };
        if (piece.footing > 0) {
            const { fits, lift } = footingAt(this.world_, pose, piece, queries);
            return fits ? { ...snap, pose: raised(pose, lift) } : null;
        }
        if (!queries.raycastAll) return snap;
        const above = raised(pose, piece.size.y).position, slack = piece.inset + 2 * worldUnitScale();
        const down = -(piece.size.y + slack);
        return queries.raycastAll(above, { x: own.x * down, y: own.y * down, z: own.z * down }).length > 0 ? snap : null;
    }

    private pieceNamed_(netId: unknown): Entity {
        const entity = typeof netId === 'number' ? this.link_.entityOf(netId) : undefined;
        return entity !== undefined && this.world_.has(entity, BuildPiece) ? entity : 0 as Entity;
    }

    private answer_(player: number, data: unknown, decide: (data: Record<string, unknown>) => BuildVerdict): void {
        if (typeof data !== 'object' || data === null) return;
        const asked = data as Record<string, unknown>;
        this.link_.message(player, ANSWER, { id: asked.id, ...decide(asked) });
    }
}

/** Asks a {@link BuildServer} from a player's machine. @experimental */
export class BuildClient {
    private readonly waiting_ = new Map<number, (verdict: BuildVerdict) => void>();
    private readonly off_: () => void;
    private next_ = 1;

    /** @param patience Seconds to wait before a request counts as lost. */
    constructor(private readonly world_: World, private readonly link_: BuildClientLink, private readonly patience = 10) {
        this.off_ = link_.onMessage(ANSWER, (data) => {
            const { id, ok, reason } = data as { id: number; ok: boolean; reason: BuildRefusal };
            this.waiting_.get(id)?.(ok ? { ok } : { ok: false, reason });
        });
    }

    /** `pose` is the world's. Fitted to `beside` it is told from that piece, so a base that moves meanwhile still holds it. */
    place(key: string, pose: BuildFrame, beside: Entity = 0 as Entity): Promise<BuildVerdict> {
        const base = this.netIdOf_(beside);
        const { position: p, rotation: r } = base ? within(pieceFrame(this.world_, beside), pose) : pose;
        return this.ask_(PLACE, { key, at: [p.x, p.y, p.z], turn: [r.x, r.y, r.z, r.w], beside: base });
    }

    remove(piece: Entity): Promise<BuildVerdict> {
        return this.ask_(REMOVE, { piece: this.netIdOf_(piece) });
    }

    dispose(): void {
        this.off_();
        for (const settle of [...this.waiting_.values()]) settle({ ok: false, reason: 'lost' });
    }

    private netIdOf_(entity: Entity): number {
        const replicated = getComponent('Replicated');
        if (!entity || !replicated || !this.world_.has(entity, replicated)) return 0;
        return (this.world_.get(entity, replicated) as { netId: number }).netId;
    }

    private ask_(type: string, data: Record<string, unknown>): Promise<BuildVerdict> {
        const id = this.next_++;
        return new Promise((resolve) => {
            const settle = (verdict: BuildVerdict) => { clearTimeout(timer); this.waiting_.delete(id); resolve(verdict); };
            const timer = setTimeout(() => settle({ ok: false, reason: 'lost' }), this.patience * 1000);
            this.waiting_.set(id, settle);
            if (!this.link_.message(type, { id, ...data })) settle({ ok: false, reason: 'lost' });
        });
    }
}

/** A world pose in `frame`'s own terms. */
function within(frame: BuildFrame, pose: BuildFrame): BuildFrame {
    const back: Quat = q.conjugate(frame.rotation);
    const from: Vec3 = { x: pose.position.x - frame.position.x, y: pose.position.y - frame.position.y, z: pose.position.z - frame.position.z };
    return { position: q.rotate(back, from), rotation: q.normalize(q.mul(back, pose.rotation)) };
}
