// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    buildIndex.ts
 * @brief   Where a world's built pieces stand, in a grid, so a question about one place costs what stands near it.
 *
 * The grid follows the world's change journals. A piece under a parent is kept by its place in that parent, so a base
 * on a ship moves without touching the grid. The journals carry script writes: a piece driven by a timeline, a tween
 * or an animation belongs under the entity that is animated.
 */
import { BuildGhost, BuildPiece, BuildSocket, composeFrame, pieceFrame, pieceOf, socketNodesOf, type BuiltSocket, type SocketSpec } from './buildPiece';
import { getComponent, Parent, Transform, type AnyComponentDef } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity, Vec3 } from '../types';
import { q } from '../math/quat';

interface PieceEntry {
    piece: Entity;
    /** In the piece's frame. */
    sockets: Array<SocketSpec & { socket: Entity }>;
    /** The entities whose place decides the sockets': the sockets and what stands between them and the piece. */
    nodes: Entity[];
    /** From the piece's origin to its furthest socket or box corner. */
    radius: number;
    /** Null for a preview: it is no part of the base, though its sockets may yet be. */
    group: PieceGroup | null;
    cell: number;
}

/** The pieces under one parent, or under none (0), at their places in it. */
interface PieceGroup {
    parent: Entity;
    size: number;
    cells: Map<number, PieceEntry[]>;
}

const NO_PARENT = 0 as Entity;
const WATCHED_MEMBERS: readonly AnyComponentDef[] = [BuildPiece, BuildGhost, BuildSocket, Parent];
const WATCHED_WRITES: readonly AnyComponentDef[] = [BuildPiece, BuildSocket, Parent, Transform];

/** Two cells may share a number; the exact distance is always asked afterwards. */
function cellOf(x: number, y: number, z: number): number {
    return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
}

/** A body the solver moves is written past the journals, so its cell cannot be trusted. */
function movesFreely(world: World, piece: Entity): boolean {
    const def = getComponent('RigidBody3D');
    if (!def || !world.has(piece, def)) return false;
    return (world.get(piece, def) as { bodyType?: number }).bodyType !== 0;
}

export class BuildIndex {
    private readonly entries_ = new Map<Entity, PieceEntry>();
    private readonly groups_ = new Map<Entity, PieceGroup>();
    private readonly loose_ = new Set<PieceEntry>();
    /** Socket or node to the piece it was read for. */
    private readonly ownerOf_ = new Map<Entity, Entity>();
    /** Sockets seen before they hung under a piece. */
    private readonly orphans_ = new Set<Entity>();
    private readonly dirty_ = new Set<Entity>();
    private readonly changed_ = new Set<Entity>();
    /** Told the pieces that came, went, moved or changed, once the index is right again; null when it was made anew. */
    onChange: ((pieces: ReadonlySet<Entity> | null) => void) | null = null;
    private members_: Array<[AnyComponentDef, number]> = [];
    private writes_: Array<[AnyComponentDef, number]> = [];
    private lifetime_: symbol | null = null;
    private cellSize_ = 1;
    private radius_ = 0;

    constructor(private readonly world_: World) {}

    get size(): number { return this.entries_.size; }

    /** The pieces of the base, previews left out. */
    *pieces(): Generator<Entity> {
        this.sync();
        for (const { piece, group } of this.entries_.values()) if (group) yield piece;
    }

    stands(piece: Entity): boolean { return !!this.entries_.get(piece)?.group; }

    /** Sockets within `reach` of `point`, in the world frame. */
    near(point: Vec3, reach: number): BuiltSocket[] {
        const out: BuiltSocket[] = [];
        this.visit_(point, reach, (entry) => {
            const frame = pieceFrame(this.world_, entry.piece);
            if (Math.hypot(frame.position.x - point.x, frame.position.y - point.y, frame.position.z - point.z) > reach + entry.radius) return;
            for (const s of entry.sockets) {
                const at = composeFrame(frame, s);
                if (Math.hypot(at.position.x - point.x, at.position.y - point.y, at.position.z - point.z) > reach) continue;
                const link = this.world_.get(s.socket, BuildSocket).link;
                out.push({
                    ...at, kind: s.kind, mates: s.mates, socket: s.socket, piece: entry.piece, pieceRotation: frame.rotation,
                    link: link && this.world_.valid(link) ? link : NO_PARENT,
                });
            }
        });
        // Fits that tie go to the first asked, so the order must not follow how the grid was filled.
        return out.sort((a, b) => a.socket - b.socket);
    }

    /** Reads what changed since the last call. A query does this itself; a frame does it so the journals stay short. */
    sync(): void {
        const world = this.world_;
        if (this.lifetime_ !== world.entityLifetime) {
            this.reseed_();
            this.changed_.clear();
            this.onChange?.(null);
            return;
        }
        const members = world.mutationSequence('topology'), writes = world.mutationSequence('write');
        const note = (component: AnyComponentDef, entity: Entity) => {
            if (this.entries_.has(entity) || component === BuildPiece || component === BuildGhost) this.dirty_.add(entity);
            const owner = this.ownerOf_.get(entity);
            if (owner) this.dirty_.add(owner);
            if (component === BuildSocket) this.orphans_.add(entity);
        };
        for (const [component, reader] of this.members_) {
            for (const entity of world.mutationsForCursor(component, 'topology', reader)) note(component, entity);
            world.advanceMutationCursor(component, 'topology', reader, members);
        }
        for (const [component, reader] of this.writes_) {
            for (const entity of world.mutationsForCursor(component, 'write', reader)) note(component, entity);
            world.advanceMutationCursor(component, 'write', reader, writes);
        }
        this.settle_();
        if (this.changed_.size === 0) return;
        const changed = new Set(this.changed_);
        this.changed_.clear();
        this.onChange?.(changed);
    }

    /** A socket that left one piece may hang under another, which is then read again too. */
    private settle_(): void {
        const world = this.world_;
        do {
            for (const piece of this.dirty_) {
                this.dirty_.delete(piece);
                this.refresh_(piece);
            }
            for (const socket of this.orphans_) {
                const live = world.valid(socket) && world.has(socket, BuildSocket);
                const piece = live ? pieceOf(world, socket) : NO_PARENT;
                if (piece) this.dirty_.add(piece);
                if (piece || !live) this.orphans_.delete(socket);
            }
        } while (this.dirty_.size);
    }

    dispose(): void {
        for (const [component, reader] of this.members_) this.world_.disposeMutationCursor(component, 'topology', reader);
        for (const [component, reader] of this.writes_) this.world_.disposeMutationCursor(component, 'write', reader);
        this.members_ = [];
        this.writes_ = [];
        this.lifetime_ = null;
    }

    private reseed_(): void {
        const world = this.world_;
        this.dispose();
        this.entries_.clear();
        this.groups_.clear();
        this.loose_.clear();
        this.ownerOf_.clear();
        this.orphans_.clear();
        this.dirty_.clear();
        this.radius_ = 0;
        this.cellSize_ = 1;
        this.lifetime_ = world.entityLifetime;
        const body = getComponent('RigidBody3D');
        const bodies = body ? [body] : [];
        this.members_ = [...WATCHED_MEMBERS, ...bodies].map((c) => [c, world.registerMutationCursor(c, 'topology')]);
        this.writes_ = [...WATCHED_WRITES, ...bodies].map((c) => [c, world.registerMutationCursor(c, 'write')]);
        for (const piece of world.getEntitiesWithComponents([BuildPiece])) this.dirty_.add(piece);
        for (const socket of world.getEntitiesWithComponents([BuildSocket])) this.orphans_.add(socket);
        this.settle_();
    }

    private refresh_(piece: Entity): void {
        const world = this.world_;
        if (this.onChange) this.changed_.add(piece);
        for (const node of this.drop_(piece)) {
            if (world.valid(node) && world.has(node, BuildSocket)) this.orphans_.add(node);
        }
        if (!world.valid(piece) || world.isDestructionPending(piece) || !world.has(piece, BuildPiece)) return;
        const { sockets, nodes } = socketNodesOf(world, piece);
        const data = world.get(piece, BuildPiece);
        let radius = Math.hypot(Math.abs(data.centre.x) + data.size.x / 2, Math.abs(data.centre.y) + data.size.y / 2, Math.abs(data.centre.z) + data.size.z / 2);
        for (const s of sockets) radius = Math.max(radius, Math.hypot(s.position.x, s.position.y, s.position.z));
        const entry: PieceEntry = { piece, sockets, nodes, radius, group: null, cell: 0 };
        this.entries_.set(piece, entry);
        for (const node of nodes) {
            const before = this.ownerOf_.get(node);
            if (before) this.dirty_.add(before);
            this.ownerOf_.set(node, piece);
            this.orphans_.delete(node);
        }
        if (world.has(piece, BuildGhost)) return;
        const parent = world.has(piece, Parent) ? world.get(piece, Parent).entity : NO_PARENT;
        let group = this.groups_.get(parent);
        if (!group) { group = { parent, size: 0, cells: new Map() }; this.groups_.set(parent, group); }
        entry.group = group;
        group.size++;
        this.radius_ = Math.max(this.radius_, radius);
        if (movesFreely(world, piece)) { this.loose_.add(entry); return; }
        // A cell about as wide as a piece keeps few pieces in a cell and few cells in a reach.
        if (radius > this.cellSize_) {
            this.cellSize_ = radius * 2;
            this.regrid_();
        } else this.place_(entry);
    }

    private place_(entry: PieceEntry): void {
        const at = this.world_.get(entry.piece, Transform).position, size = this.cellSize_;
        entry.cell = cellOf(Math.floor(at.x / size), Math.floor(at.y / size), Math.floor(at.z / size));
        const { cells } = entry.group!;
        const held = cells.get(entry.cell);
        if (held) held.push(entry);
        else cells.set(entry.cell, [entry]);
    }

    private regrid_(): void {
        for (const group of this.groups_.values()) group.cells.clear();
        for (const entry of this.entries_.values()) if (entry.group && !this.loose_.has(entry)) this.place_(entry);
    }

    /** Takes a piece out and answers what it held. */
    private drop_(piece: Entity): readonly Entity[] {
        const entry = this.entries_.get(piece);
        if (!entry) return [];
        this.entries_.delete(piece);
        for (const node of entry.nodes) if (this.ownerOf_.get(node) === piece) this.ownerOf_.delete(node);
        const { group } = entry;
        if (!group) return entry.nodes;
        if (!this.loose_.delete(entry)) {
            const held = group.cells.get(entry.cell)!;
            held[held.indexOf(entry)] = held[held.length - 1]!;
            held.pop();
            if (held.length === 0) group.cells.delete(entry.cell);
        }
        if (--group.size === 0) this.groups_.delete(group.parent);
        return entry.nodes;
    }

    /** Every piece that may reach within `reach` of `point`, once each. */
    private visit_(point: Vec3, reach: number, each: (entry: PieceEntry) => void): void {
        this.sync();
        for (const entry of this.loose_) each(entry);
        const wide = reach + this.radius_, size = this.cellSize_;
        for (const group of this.groups_.values()) {
            let at = point, sx = 1, sy = 1, sz = 1;
            if (group.parent) {
                if (!this.world_.valid(group.parent) || !this.world_.has(group.parent, Transform)) continue;
                const t = this.world_.get(group.parent, Transform);
                sx = Math.abs(t.worldScale.x) || 1; sy = Math.abs(t.worldScale.y) || 1; sz = Math.abs(t.worldScale.z) || 1;
                const back = q.rotate(q.conjugate(t.worldRotation), { x: point.x - t.worldPosition.x, y: point.y - t.worldPosition.y, z: point.z - t.worldPosition.z });
                at = { x: back.x / (t.worldScale.x || 1), y: back.y / (t.worldScale.y || 1), z: back.z / (t.worldScale.z || 1) };
            }
            const x0 = Math.floor((at.x - wide / sx) / size), x1 = Math.floor((at.x + wide / sx) / size);
            const y0 = Math.floor((at.y - wide / sy) / size), y1 = Math.floor((at.y + wide / sy) / size);
            const z0 = Math.floor((at.z - wide / sz) / size), z1 = Math.floor((at.z + wide / sz) / size);
            // A reach across the whole base is cheaper read off the cells that hold something.
            if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) >= group.cells.size) {
                for (const held of group.cells.values()) for (const entry of held) each(entry);
                continue;
            }
            const seen = new Set<number>();
            for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
                const cell = cellOf(x, y, z);
                if (seen.has(cell)) continue;
                seen.add(cell);
                const held = group.cells.get(cell);
                if (held) for (const entry of held) each(entry);
            }
        }
    }
}

const indexes = new WeakMap<World, BuildIndex>();

/** The world's index, made on the first call. */
export function buildIndexOf(world: World): BuildIndex {
    let index = indexes.get(world);
    if (!index) { index = new BuildIndex(world); indexes.set(world, index); }
    return index;
}

/** Keeps a world's journals short. Does nothing in a world nobody builds in. */
export function syncBuildIndex(world: World): void {
    indexes.get(world)?.sync();
}
