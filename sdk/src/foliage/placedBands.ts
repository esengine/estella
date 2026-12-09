// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { RuntimeOnly, Transform } from '../ecs/component';
import type { World } from '../ecs/world';
import type { Entity } from '../types';
import type { GrownCell, ReadyKinds } from './plantGrowth';
import type { PlacedKind } from './plantKind';

type Band = 'near' | 'far';
interface KindDraw { entity: Entity; ready: boolean }
type BandDraws = Map<number, KindDraw>;
type CellDraws = Partial<Record<Band, BandDraws>>;

/** Select one complete representation of each kind in a cell of the primary orthographic view. */
export class PlacedBands {
    private readonly published_ = new Map<number, CellDraws>();
    private readonly draws_ = new WeakMap<GrownCell, BandDraws>();
    private farPreferred_: readonly boolean[] | null = null;

    constructor(private readonly world_: World) {}

    setView(distance: number | undefined, kinds: readonly PlacedKind[], detail: number): void {
        const next = distance === undefined ? null : kinds.map(kind => distance >= kind.drawDistance * detail);
        const previous = this.farPreferred_;
        if (next === previous || (next && previous && next.length === previous.length && next.every((far, i) => far === previous[i]))) return;
        this.farPreferred_ = next;
        for (const draws of this.published_.values()) this.sync(draws);
    }

    prepare(cell: GrownCell, key: number, kinds: readonly PlacedKind[], assets: ReadyKinds): void {
        const root = cell.entity!;
        const groups: BandDraws = new Map();
        this.draws_.set(cell, groups);
        cell.drawBand = {
            parentOf: kind => {
                if (!(kinds[kind]!.farDistance > 0 && assets.kinds[kind]?.length && assets.far[kind]?.length)) return root;
                const known = groups.get(kind);
                if (known) return known.entity;
                const entity = this.world_.spawn(`Plant detail ${kind}`);
                this.world_.insert(entity, RuntimeOnly);
                this.world_.insert(entity, Transform, {});
                this.world_.setParent(entity, root);
                groups.set(kind, { entity, ready: false });
                this.syncPublished(key, kind);
                return entity;
            },
            ready: kind => {
                const group = groups.get(kind);
                if (!group) return;
                group.ready = true;
                this.syncPublished(key, kind);
            },
        };
    }

    publish(cell: GrownCell, key: number, band: Band): void {
        const groups = this.draws_.get(cell);
        if (!groups) return;
        const draws = this.published_.get(key) ?? {};
        draws[band] = groups;
        this.published_.set(key, draws);
        for (const kind of groups.keys()) this.syncKind(draws, kind);
    }

    release(cell: GrownCell, key: number, band: Band): void {
        const draws = this.published_.get(key);
        const groups = this.draws_.get(cell);
        if (!draws || !groups || draws[band] !== groups) return;
        delete draws[band];
        if (!draws.near && !draws.far) this.published_.delete(key);
        else for (const kind of groups.keys()) this.syncKind(draws, kind);
    }

    private syncPublished(key: number, kind: number): void {
        const draws = this.published_.get(key);
        if (draws) this.syncKind(draws, kind);
    }

    private sync(draws: CellDraws): void {
        if (draws.near) for (const kind of draws.near.keys()) this.syncKind(draws, kind);
        if (draws.far) for (const kind of draws.far.keys()) if (!draws.near?.has(kind)) this.syncKind(draws, kind);
    }

    private syncKind(draws: CellDraws, kind: number): void {
        const near = draws.near?.get(kind), far = draws.far?.get(kind);
        const preference = this.farPreferred_;
        // A far proxy bridges a partial near build, and a complete near kind bridges an absent far cell.
        const showFar = preference !== null && Boolean(far?.ready) && (!near?.ready || preference[kind] === true);
        if (near) this.setActive(near.entity, !showFar);
        if (far) this.setActive(far.entity, preference === null || showFar || !near);
    }

    private setActive(entity: Entity, active: boolean): void {
        if (this.world_.valid(entity) && this.world_.isEntitySelfActive(entity) !== active) this.world_.setEntitySelfActive(entity, active);
    }
}
