// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    move.ts
 * @brief   The smallest whole system: a query over an engine component and a
 *          project one, and a resource. The shape most shipped systems have.
 */
import { defineComponent, defineSystem, Query, Mut, Res, Time, Transform } from 'esengine';

export const Mover = defineComponent('Mover', {
    speed: 100,
    directionX: 1,
    directionY: 0,
});

export const moveSystem = defineSystem(
    [Query(Mut(Transform), Mover), Res(Time)],
    (query, time) => {
        for (const [_entity, transform, mover] of query) {
            transform.position.x += mover.directionX * mover.speed * time.delta;
            transform.position.y += mover.directionY * mover.speed * time.delta;
        }
    },
    { name: 'MoveSystem' },
);
