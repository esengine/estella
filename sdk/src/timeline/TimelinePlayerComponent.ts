// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TimelinePlayerComponent.ts
 * @brief   The component that plays a timeline on an entity, and the rule for reading its wrap mode.
 *
 * Kept apart from the plugin that ticks it: the animator and AI conditions read this data too, and must not
 * depend on that system.
 */

import { registeredAssetFields } from '../asset/registeredAssetFields';
import { defineComponent } from '../ecs/component';
import { wrapModeFromName, isWrapModeName, type WrapMode } from './TimelineTypes';

export interface TimelinePlayerData {
    timeline: string;
    playing: boolean;
    speed: number;
    /** Overrides the wrap mode the CLIP declares; empty means the clip's own. */
    wrapMode: string;
    /** Latched when a Once clip completes; cleared when `playing` is raised again. Runtime state, not authored. */
    finished: boolean;
    /** Binding names, and in `bindings` (same order) the entity each is bound to: what a track path `@Name` animates. */
    bindingNames: string[];
    bindings: number[];
    /**
     * The playback range, `rangeStart` to `rangeEnd` seconds; a `rangeEnd` of 0 is the timeline's end. A once
     * timeline finishes at the range's end, a looping one loops within it.
     */
    rangeStart: number;
    rangeEnd: number;
    /** Runs on real time, so it plays on while the game is paused (Time.scale 0). */
    unscaledTime: boolean;
}

/**
 * The clip's wrap mode unless the player overrides it. A string that is not a wrap mode name is treated as a
 * typo and leaves the clip's own mode standing.
 */
export function resolveWrapMode(playerWrapMode: string, assetWrapMode: WrapMode): WrapMode {
    return isWrapModeName(playerWrapMode) ? wrapModeFromName(playerWrapMode) : assetWrapMode;
}

export const TimelinePlayer = /* @__PURE__ */ defineComponent<TimelinePlayerData>('TimelinePlayer', {
    timeline: '',
    playing: false,
    speed: 1.0,
    wrapMode: '',
    finished: false,
    bindingNames: [],
    bindings: [],
    rangeStart: 0,
    rangeEnd: 0,
    unscaledTime: false,
}, {
    assetFields: [registeredAssetFields.TimelinePlayer],
    // Remapped with the scene like any entity reference, so a binding names the entity the scene loads as.
    entityFields: ['bindings'],
    fields: {
        bindings: { rowLabelsFrom: 'bindingNames', tooltip: 'What each of the timeline’s bound tracks (a path starting @Name) animates on this player.' },
        wrapMode: { tooltip: "Override the clip's own wrap mode: once, loop or pingPong. Empty uses what the clip declares." },
        finished: { advanced: true, tooltip: 'Clip completed (runtime, read-only). Raise Playing to replay.' },
        rangeStart: { min: 0, step: 0.05, unit: 's', tooltip: 'Where this player starts in the timeline.' },
        rangeEnd: { min: 0, step: 0.05, unit: 's', tooltip: 'Where it ends, or loops back from; 0 is the timeline’s end.' },
        unscaledTime: { tooltip: 'Run on real time, on while the game is paused (Time.scale 0).' },
    },
});
