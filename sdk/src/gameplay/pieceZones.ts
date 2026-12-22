// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    pieceZones.ts
 * @brief   The ground a base keeps clear of a generated world's plants, kept from the pieces that stand.
 *
 * Read from the pieces and not written by what sets them down, so a piece that came over the network, from a save or
 * with a scene clears its ground like one a player built.
 */
import { BuildPiece, composeFrame, pieceFrame, type BuildFrame, type BuildPieceData } from './buildPiece';
import { buildIndexOf } from './buildIndex';
import type { World } from '../ecs/world';
import { worldUnitScale } from '../ecs/worldUnits';
import type { Entity, Vec3 } from '../types';
import { q } from '../math/quat';

/**
 * The part of a generated world's zone store (worldgen/zones.ts) building needs: a piece reserves its footprint
 * there so plants stay off it. @experimental
 */
export interface BuildZones {
    set(zone: BuildZone): void;
    delete(id: string): void;
}

/** A rotated box at the piece's base, shaped as a worldgen ZoneDef. @experimental */
export interface BuildZone {
    id: string;
    kind: string;
    shape: { type: 'rect'; x: number; y: number; z: number; halfX: number; halfZ: number; yaw: number; facing: [number, number, number] };
    falloff: number;
    priority: number;
    excludes: string[];
}

/** @experimental */
export function pieceZoneId(piece: Entity): string {
    return `build:${piece}`;
}

/** The footprint at the box's base, cleared out to `clearance`. Null when `clearance` is 0. @experimental */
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

/**
 * Which plants thin out at a zone's edge is drawn by its id, so the id is the place: the server, each player and the
 * next run then keep the same ones.
 */
function placeOf({ position, rotation }: BuildFrame, { size }: BuildPieceData): string {
    const near = ({ x, y, z }: Vec3, per: number) => [x, y, z].map((v) => Math.round(v * per) + 0);
    const unit = 1 / worldUnitScale();
    return `build:${[
        ...near(position, unit), ...near(q.rotate(rotation, { x: 1, y: 0, z: 0 }), 100), ...near(q.rotate(rotation, { x: 0, y: 0, z: 1 }), 100), ...near(size, unit),
    ].join()}`;
}

class PieceZones {
    private store_: BuildZones | null = null;
    private readonly held_ = new Map<Entity, string>();

    constructor(private readonly world_: World, public zones: () => BuildZones | null) {}

    /** `changed` is null when every piece is to be read again. */
    sync(changed: Iterable<Entity> | null): void {
        const world = this.world_, index = buildIndexOf(world), store = this.zones();
        if (store !== this.store_) { this.clear(); this.store_ = store; changed = null; }
        if (!store) return;
        const pieces = changed ? [...changed] : [...new Set([...index.pieces(), ...this.held_.keys()])];
        if (pieces.length === 0) return;
        world.ensureTransformsComposed();
        const fresh: BuildZone[] = [], left: string[] = [];
        for (const piece of pieces) {
            const had = this.held_.get(piece);
            let zone: BuildZone | null = null;
            if (index.stands(piece)) {
                const data = world.get(piece, BuildPiece), frame = pieceFrame(world, piece);
                zone = pieceZone(placeOf(frame, data), frame, data);
            }
            if (had !== undefined && had !== zone?.id) left.push(had);
            if (zone) { fresh.push(zone); this.held_.set(piece, zone.id); } else this.held_.delete(piece);
        }
        // One piece may have come where another left.
        for (const id of left) store.delete(id);
        for (const zone of fresh) store.set(zone);
    }

    clear(): void {
        for (const id of this.held_.values()) this.store_?.delete(id);
        this.held_.clear();
    }
}

const keepers = new WeakMap<World, PieceZones>();

/**
 * Keeps the ground of every piece with a `clearance` clear in `zones` (`WorldGens.zones()`), from now on and however a
 * piece comes, moves or goes. One store to a world: a second call moves the zones there. Returns what stops it.
 * @experimental
 */
export function keepPieceZones(world: World, zones: () => BuildZones | null): () => void {
    let keeper = keepers.get(world);
    if (keeper) keeper.zones = zones;
    else {
        keeper = new PieceZones(world, zones);
        keepers.set(world, keeper);
        buildIndexOf(world).onChange = (pieces) => { keepers.get(world)?.sync(pieces); };
    }
    keeper.sync(null);
    return () => {
        const now = keepers.get(world);
        if (!now || now.zones !== zones) return;
        now.clear();
        keepers.delete(world);
        buildIndexOf(world).onChange = null;
    };
}

/** Once a frame, for a zone store that came or went without a piece changing. */
export function syncPieceZones(world: World): void {
    keepers.get(world)?.sync([]);
}
