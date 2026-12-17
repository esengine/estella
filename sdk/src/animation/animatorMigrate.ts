// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    animatorMigrate.ts
 * @brief   Bringing a parsed `.esanimator` to the version this build writes.
 *
 * A file from a later build is refused rather than partly read, since unseen layers would silently animate the
 * wrong character. Controllers built in code never pass through here.
 */

import {
    ANIMATOR_FORMAT_VERSION, legacyMotionOf,
    type AnimatorControllerDef, type AnimatorLayer, type AnimatorScope, type AnimatorState,
} from './Animator';

export interface AnimatorMigration {
    def: AnimatorControllerDef;
    /** Whether anything was upgraded; a caller may ask the author to re-save. */
    migrated: boolean;
    /** 1 for a file with no `version`. */
    fromVersion: number;
}

/** The version a file with no `version` field was written at. */
const UNVERSIONED = 1;

function isScope(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) return false;
    const o = value as Record<string, unknown>;
    return Array.isArray(o['states']) && typeof o['initialState'] === 'string';
}

/**
 * Total and idempotent: already-current data comes back with `migrated: false`.
 * Throws for a shape that cannot be reconciled, and for a version this build does
 * not know.
 */
export function migrateAnimatorController(raw: unknown): AnimatorMigration {
    if (typeof raw !== 'object' || raw === null) {
        throw new Error('Animator controller data must be an object');
    }
    const obj = raw as Record<string, unknown>;
    if (!isScope(obj)) {
        throw new Error('Animator controller must have a "states" array and an "initialState"');
    }

    const claimed = obj['version'];
    if (claimed !== undefined && (typeof claimed !== 'number' || !Number.isInteger(claimed))) {
        throw new Error('Animator controller "version" must be an integer');
    }
    const fromVersion = (claimed as number | undefined) ?? UNVERSIONED;
    if (fromVersion > ANIMATOR_FORMAT_VERSION) {
        throw new Error(
            `Animator controller is version ${fromVersion}; this build reads up to `
            + `${ANIMATOR_FORMAT_VERSION}. Update the engine rather than opening it here.`,
        );
    }
    if (obj['layers'] !== undefined) {
        if (!Array.isArray(obj['layers'])) {
            throw new Error('Animator controller "layers" must be an array');
        }
        for (const layer of obj['layers'] as AnimatorLayer[]) {
            if (!isScope(layer) || typeof layer.name !== 'string') {
                throw new Error('Every animator layer needs a name, states and an initialState');
            }
        }
    }

    const def = obj as unknown as AnimatorControllerDef;
    if (fromVersion === ANIMATOR_FORMAT_VERSION) {
        return { def, migrated: false, fromVersion };
    }
    // Version 1 is version 2 without layers. Its states may spell a motion four
    // ways; folding them into `motion` leaves later readers one.
    return {
        def: { ...normalizeScope(def), version: ANIMATOR_FORMAT_VERSION, layers: def.layers?.map(normalizeLayer) },
        migrated: true,
        fromVersion,
    };
}

/** Drops the older spellings, which would otherwise be a second answer. */
function normalizeState(state: AnimatorState): AnimatorState {
    const next: AnimatorState = { ...state };
    const motion = state.motion ?? legacyMotionOf(state);
    delete next.clip;
    delete next.blend;
    delete next.spine;
    if (motion) next.motion = motion;
    else delete next.motion;
    if (state.stateMachine) {
        next.stateMachine = { ...state.stateMachine, states: state.stateMachine.states.map(normalizeState) };
    }
    return next;
}

function normalizeScope<T extends AnimatorScope>(scope: T): T {
    return { ...scope, states: scope.states.map(normalizeState) };
}

function normalizeLayer(layer: AnimatorLayer): AnimatorLayer {
    return normalizeScope(layer);
}
