// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    animatorEvent.ts
 * @brief   What the animator says happened, for anything that cares to hear it.
 *
 * Gameplay reads the animator, never the reverse. Events go on the ECS event bus
 * rather than to callbacks, since a handler that spawned or despawned inside the
 * animator's loop would mutate the set being iterated.
 */

import { defineEvent, type EventDef } from '../ecs/event';
import type { Entity } from '../types';

/**
 * The payload is two scalars, not an open object, so a compiled system has a
 * fixed layout to read.
 *
 * @experimental
 */
export interface AnimatorEventPayload {
    /** The animated entity. */
    entity: Entity;
    /** As the clip declared it (`footstep`, `hit`). */
    name: string;
    /** 0 when the clip states none. */
    value: number;
    /** Empty when the clip states none. */
    text: string;
}

/**
 * Read with `EventReader(AnimatorEvent)`.
 *
 * @experimental
 */
export const AnimatorEvent: EventDef<AnimatorEventPayload> =
    defineEvent<AnimatorEventPayload>('AnimatorEvent', {
        entity: 0 as Entity, name: '', value: 0, text: '',
    });

/**
 * Satisfied by `EventWriter(AnimatorEvent)` or a test's array.
 *
 * @experimental
 */
export interface AnimatorEventSink {
    send(event: AnimatorEventPayload): void;
}
