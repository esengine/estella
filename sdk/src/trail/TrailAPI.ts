// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { CppRegistry } from '../wasm';
import { flushEngineStamps } from '../ecs/engineStamps';
import type { EngineApi } from '../ecs/bridge/engineApi';
import type { Entity } from '../types';
import { defineResource } from '../ecs/resource';

/**
 * Per-app motion-trail API over the registry-scoped C++ trail system, so two Apps
 * (e.g. editor tabs) drive independent trails. Consumed as the `Trail` resource.
 */
export class TrailAPI {
    private readonly module_: NonNullable<EngineApi>;
    private readonly registry_: CppRegistry;

    /** @param module whichever engine core is present (see ecs/engineApi.ts). */
    constructor(module: NonNullable<EngineApi>, registry: CppRegistry) {
        this.module_ = module;
        this.registry_ = registry;
    }

    /** Advance every trail: record points for moving emitters, age out old ones. */
    update(dt: number): void {
        flushEngineStamps(this.registry_);
        this.module_.trail_update?.(this.registry_, dt);
    }

    /** Drop an entity's recorded history (the streak vanishes instantly). */
    clear(entity: Entity): void {
        this.module_.trail_clear?.(this.registry_, entity as number);
    }
}

export const Trail = defineResource<TrailAPI>(null!, 'Trail');
