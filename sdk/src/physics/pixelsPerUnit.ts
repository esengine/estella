// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { Canvas } from '../ecs/component';
import type { World } from '../ecs/world';
import { DEFAULT_PIXELS_PER_UNIT } from '../defaults';

/**
 * Scene pixels per 2D physics metre, read from the world's Canvas.
 * @experimental
 */
export function readPixelsPerUnit(world: Pick<World, 'getEntitiesWithComponents' | 'get'>): number {
    for (const entity of world.getEntitiesWithComponents([Canvas])) {
        const scale = world.get(entity, Canvas)?.pixelsPerUnit ?? 0;
        if (Number.isFinite(scale) && scale > 0) return scale;
    }
    return DEFAULT_PIXELS_PER_UNIT;
}
