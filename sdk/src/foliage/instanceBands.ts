// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Viewpoint } from '../camera/RenderViewpoint';
import type { World } from '../ecs/world';
import { orthographicLodDistance } from '../render/lodDistance';
import type { Entity } from '../types';
import { MeshInstanceRange } from '../wasm/wasm.generated';

/** Only an edge shared with another representation is measured from the plant's origin. */
export function plantRange(hasPrevious: boolean, hasNext: boolean): MeshInstanceRange {
    if (hasPrevious) return hasNext ? MeshInstanceRange.MiddleBand : MeshInstanceRange.FarBand;
    return hasNext ? MeshInstanceRange.NearBand : MeshInstanceRange.MeshBounds;
}

interface Band {
    from: number;
    until: number;
    active: boolean;
    entities: Set<Entity>;
}

/**
 * Perspective collects select the mesh per placement. In an orthographic view every plant has the same
 * projected scale. Group cells by their shared edges so zooming only touches draws that actually switch.
 */
export class InstanceBands {
    private readonly bands_ = new Map<string, Band>();
    private distance_: number | undefined;

    constructor(private readonly world_: World) {}

    setView(view: Viewpoint | null): void {
        const distance = view && !view.perspective ? orthographicLodDistance(view.orthoHalfHeight) ?? 0 : undefined;
        if (distance === this.distance_) return;
        this.distance_ = distance;
        for (const band of this.bands_.values()) {
            const active = this.includes(band.from, band.until);
            if (band.active === active) continue;
            band.active = active;
            for (const entity of band.entities) this.world_.setEntitySelfActive(entity, active);
        }
    }

    add(entity: Entity, from: number, until: number): () => void {
        const key = `${from},${until}`;
        let band = this.bands_.get(key);
        if (!band) {
            band = { from, until, active: this.includes(from, until), entities: new Set() };
            this.bands_.set(key, band);
        }
        band.entities.add(entity);
        if (!band.active) this.world_.setEntitySelfActive(entity, false);
        return () => {
            band.entities.delete(entity);
            if (band.entities.size === 0) this.bands_.delete(key);
        };
    }

    private includes(from: number, until: number): boolean {
        return this.distance_ === undefined || (this.distance_ >= from && this.distance_ < until);
    }
}
