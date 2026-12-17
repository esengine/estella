// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    playthrough.ts
 * @brief   Progress a game publishes about itself, for automation that must prove a run can be finished.
 *
 * The game states its own progress (a checkpoint, a victory); the engine never guesses
 * it from resources. Read-only from outside: it observes a run, never drives it. Lives in
 * core because the host's observation seam reads it from every packaged game.
 */
import { defineResource } from '../ecs/resource';

export type PlaythroughValue = string | number | boolean;

/** Facts under the game's own names; an open map so the engine never defines a game's progression. */
export interface PlaythroughData {
    facts: Record<string, PlaythroughValue>;
}

export const Playthrough = defineResource<PlaythroughData>({ facts: {} }, 'Playthrough');
