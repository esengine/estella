// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  power.ts
 * @brief When the device is low on power or hot, apply a frame cap and quality ceiling, and lift them after.
 * @details Off unless the game names a {@link PowerPolicy}; an unreported reading is null and triggers nothing.
 */
import type { PowerState } from '../device/types';

/** The level names a ceiling is given in, lowest first. */
export type PowerLevel = 'low' | 'medium' | 'high';

/** @experimental */
export interface PowerPolicy {
    /** Saves when the battery is below this share (0 to 1) and not charging. Default 0.2; 0 never saves for the battery. */
    lowBattery?: number;
    /** Saves under thermal pressure of this level or worse: 'serious' (default), 'critical', or 'never'. */
    thermal?: 'serious' | 'critical' | 'never';
    /** The frame cap while saving, in frames a second (default 30). Never raises a cap the game already set lower. */
    fps?: number;
    /** The quality level no level may exceed while saving (default 'medium'). */
    ceiling?: PowerLevel;
    /** The thermal pressure that also holds the level at 'low' and the cap at half of `fps`, never below 15 (default 'critical'; 'never' for none). */
    severe?: 'critical' | 'never';
}

/** What saving does, as the quality system applies it. */
export interface PowerDecision {
    saving: boolean;
    /** The frame cap, or 0 for none. */
    fps: number;
    /** The level ceiling, or null for none. */
    ceiling: PowerLevel | null;
    /** Why it is saving, or 'none'. */
    reason: 'none' | 'battery' | 'thermal' | 'critical';
}

const THERMAL_RANK = { nominal: 0, fair: 1, serious: 2, critical: 3 } as const;

/** What the policy says to do about the state the device is in. A null in the state is a reason that cannot hold. */
export function decidePower(state: PowerState, policy: PowerPolicy): PowerDecision {
    const none: PowerDecision = { saving: false, fps: 0, ceiling: null, reason: 'none' };
    const lowBattery = policy.lowBattery ?? 0.2;
    const thermal = state.thermal ? THERMAL_RANK[state.thermal] : 0;
    const thermalAt = policy.thermal === 'never' ? Infinity : policy.thermal === 'critical' ? 3 : 2;
    const severeAt = policy.severe === 'never' ? Infinity : 3;
    const lowPower = lowBattery > 0 && state.level !== null && state.level < lowBattery && state.charging === false;
    const hot = thermal >= thermalAt;
    if (!lowPower && !hot) return none;
    const fps = Math.max(policy.fps ?? 30, 1);
    const severe = thermal >= severeAt;
    return {
        saving: true,
        fps: severe ? Math.max(Math.round(fps / 2), 15) : fps,
        ceiling: severe ? 'low' : policy.ceiling ?? 'medium',
        reason: severe ? 'critical' : hot ? 'thermal' : 'battery',
    };
}
