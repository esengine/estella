// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/binding/two-way.ts
 * @brief   Two-way binding between a Signal and a widget value (slider, toggle, dropdown).
 * @details Writes down through `bind`, up through `change`; equal values no-op, which breaks the loop.
 */
import type { World } from '../../ecs/world';
import type { Entity } from '../../types';
import type { ComponentDef } from '../../ecs/component';
import { UIEventType, type UIEventQueue } from '../core/events';
import type { Signal } from './signal';
import { bind } from './bind';

/**
 * Two-way bind `signal` to `component.field`; `payloadKey` names the value in the `change` payload. Returns a
 * dispose for both directions.
 */
export function bindWidgetValue<C extends object, K extends keyof C>(
    world: World,
    events: UIEventQueue,
    entity: Entity,
    component: ComponentDef<C>,
    field: K,
    signal: Signal<C[K]>,
    payloadKey: string = field as string,
): () => void {
    const down = bind(world, entity, component, field, signal);
    const up = events.on(entity, UIEventType.Change, (ev) => {
        const payload = ev.data as Record<string, unknown> | undefined;
        if (!payload || !(payloadKey in payload)) return;
        signal.set(payload[payloadKey] as C[K]);
    });
    return () => {
        down();
        up();
    };
}
