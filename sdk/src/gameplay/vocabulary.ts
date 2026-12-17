// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    vocabulary.ts
 * @brief   The names authored content uses to reach gameplay.
 *
 * Its own module so animator assets, input maps and event bindings can name these from `esengine` without pulling
 * in the `esengine/gameplay` runtime.
 */

/**
 * Animator parameters and triggers a controller sets. Shared with the hunter, so one graph drives a player and an
 * enemy.
 */
export const TPC_SPEED = 'speed';
export const TPC_GROUNDED = 'grounded';
/** Set the frame a jump was ACCEPTED, not the frame one was asked for. */
export const TPC_JUMP = 'jump';
export const TPC_DODGE = 'dodge';
export const TPC_ATTACK = 'attack';
/** A bool: the character is sprinting, so a graph can pick a sprint gait apart from a run at the same speed. */
export const TPC_SPRINT = 'sprint';
/** Set the frame a blow broke the character's poise (Health.poise): the flinch that interrupts what it was doing. */
export const TPC_STAGGER = 'stagger';

/**
 * Requests a dodge; the animator decides whether one happens. With a controller `sprintSpeed` a tap dodges on
 * release and a hold sprints.
 */
export const DODGE_KEY = 'ShiftLeft';

export const ATTACK_KEY = 'KeyJ';

/** Toggles a ThirdPersonCamera lock (needs `lockRange`) onto the nearest foe in front. */
export const LOCK_KEY = 'KeyQ';

/** Clip events melee reads. Names rather than times, so re-timing a swing re-times its hit. */
export const COMBAT_ATTACK_START = 'attack-start';
export const COMBAT_HIT = 'hit';
export const COMBAT_ATTACK_END = 'attack-end';
/**
 * A clip's active frames, as an event with a duration. While open the swing sweeps the path its anchor travels each
 * frame, so a blade faster than its own reach still hits what it passed; closing or leaving the clip ends the swing.
 */
export const COMBAT_ATTACK_ACTIVE = 'attack-active';
/** A clip window in which a transition with `{ param: 'combo', op: 'window' }` may chain the next attack. */
export const COMBAT_COMBO_WINDOW = 'combo';
/** A clip window, such as a dodge's, during which no blow lands on the character. */
export const COMBAT_INVULNERABLE = 'invulnerable';
