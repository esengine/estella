// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    collisionGeometry.ts
 * @brief   Static triangles made while the game runs (terrain tiles and the like), for the physics world to collide with.
 *
 * Makers and the 3D physics world never reference each other: a server without physics still makes pieces, and physics
 * needs no terrain module. Physics keeps one static body per key and replaces it whole when the key is set again.
 */
import type { App } from '../app/app';
import { defineResource } from '../ecs/resource';
import type { Entity } from '../types';

/** One piece of static geometry, in world units. */
export interface CollisionPiece {
    /** The entity the piece belongs to: what a contact or a ray that hits it reports. */
    owner: Entity;
    /** Where the piece's positions are measured from, in the world. */
    origin: readonly [number, number, number];
    /** `vertexCount * 3` floats, relative to `origin`. */
    positions: Float32Array;
    /** Three a triangle, counter-clockwise seen from the side that faces out. */
    indices: Uint32Array;
    friction: number;
    restitution: number;
    /** The collision layer (0 to 15). */
    layer: number;
}

/** Whether a maker still owes static geometry at a world place: pieces that will be there and are not yet. */
export type OwedAt = (x: number, y: number, z: number) => boolean;

export class CollisionGeometry {
    private readonly pieces_ = new Map<string, CollisionPiece>();
    private readonly owed_ = new Map<string, OwedAt>();
    /** Bumped on every change, so a reader can skip a frame where nothing changed. */
    revision = 0;

    set(key: string, piece: CollisionPiece): void {
        this.pieces_.set(key, piece);
        this.revision++;
    }

    delete(key: string): void {
        if (this.pieces_.delete(key)) this.revision++;
    }

    get(key: string): CollisionPiece | undefined {
        return this.pieces_.get(key);
    }

    deleteAll(prefix: string): void {
        for (const key of [...this.pieces_.keys()]) if (key.startsWith(prefix)) this.delete(key);
    }

    entries(): IterableIterator<[string, CollisionPiece]> {
        return this.pieces_.entries();
    }

    get size(): number {
        return this.pieces_.size;
    }

    /**
     * Says where a maker still owes pieces (a heightmap still loading, a tile still being cut). Physics holds bodies there
     * still until the pieces come, so nothing falls through ground about to exist. Called per body per step: keep `at` a lookup.
     */
    owe(key: string, at: OwedAt): void {
        this.owed_.set(key, at);
    }

    settle(key: string): void {
        this.owed_.delete(key);
    }

    get owing(): boolean {
        return this.owed_.size > 0;
    }

    owedAt(x: number, y: number, z: number): boolean {
        for (const at of this.owed_.values()) if (at(x, y, z)) return true;
        return false;
    }
}

export const CollisionGeometryRes = defineResource<CollisionGeometry>(new CollisionGeometry(), 'CollisionGeometry');

/** The app's collision geometry, installed on first use. */
export function collisionGeometryOf(app: App): CollisionGeometry {
    if (!app.hasResource(CollisionGeometryRes)) app.insertResource(CollisionGeometryRes, new CollisionGeometry());
    return app.getResource(CollisionGeometryRes);
}
