// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    wetGroundState.ts
 * @brief   The wet ground map the effects read this frame (wetGround.ts steps it), handed to them by the volume system.
 */
import type { EffectUniformDef } from './effects';
import type { PostProcessAPI } from './PostProcessAPI';

/** The sampler the rain and the reflections read the map by. */
export const WET_MAP_TEXTURE = 'u_wetMap';

/** The map's texture ref and window: low corner, side, world units a metre. */
export interface WetGroundNow { ref: string; x: number; z: number; size: number; metre: number }

/** The map's window, written with it each frame: its low corner (world x, z), its side (0: no map) and the project's world units a metre. */
export const WET_MAP_UNIFORMS: EffectUniformDef[] = [
    { name: 'u_wetMapX', label: 'Wet Map X', min: -1e9, max: 1e9, step: 1, defaultValue: 0, internal: true },
    { name: 'u_wetMapZ', label: 'Wet Map Z', min: -1e9, max: 1e9, step: 1, defaultValue: 0, internal: true },
    { name: 'u_wetMapSize', label: 'Wet Map Size', min: 0, max: 1e9, step: 1, defaultValue: 0, internal: true },
    { name: 'u_wetMapMetre', label: 'Wet Map Metre', min: 0.01, max: 1e6, step: 1, defaultValue: 100, internal: true },
];
/** The rain effect's say over how long the ground takes: to soak, to dry, for the puddles to fill and to drain, in seconds. */
export const WET_TIME_UNIFORMS: EffectUniformDef[] = [
    { name: 'u_soakTime', label: 'Soak Time', min: 0.1, max: 3600, step: 0.1, defaultValue: 20 },
    { name: 'u_dryTime', label: 'Dry Time', min: 0.1, max: 7200, step: 0.1, defaultValue: 90 },
    { name: 'u_fillTime', label: 'Puddle Fill Time', min: 0.1, max: 3600, step: 0.1, defaultValue: 60 },
    { name: 'u_drainTime', label: 'Puddle Dry Time', min: 0.1, max: 7200, step: 0.1, defaultValue: 240 },
    // How fast standing water runs downhill to the low places, metres a second; 0 leaves it where it fell.
    { name: 'u_runoff', label: 'Runoff Speed', min: 0, max: 5, step: 0.01, defaultValue: 0.5 },
];

const maps = new WeakMap<PostProcessAPI, WetGroundNow>();

/** Whether this pipeline still has a map for 3D rain to dry. */
export function hasWetGround(api: PostProcessAPI): boolean {
    return maps.has(api);
}

/** Sets the map the effects read from the next resolve on; null while there is none. */
export function setWetGround(api: PostProcessAPI, now: WetGroundNow | null): void {
    if (now) maps.set(api, now);
    else maps.delete(api);
}

/** Hands the map to the rain and the reflections effects resolved this frame (the volume system, after the volumes). */
export function applyWetGroundToEffects(api: PostProcessAPI, effects: Map<string, { enabled: boolean; uniforms: Map<string, number>; textures: Map<string, string> }>): void {
    const wetNow = maps.get(api);
    for (const type of ['rain', 'ssr']) {
        const effect = effects.get(type);
        if (!effect || !effect.enabled) continue;
        effect.uniforms.set('u_wetMapSize', wetNow ? wetNow.size : 0);
        if (!wetNow) {
            effect.textures.delete(WET_MAP_TEXTURE);
            continue;
        }
        effect.uniforms.set('u_wetMapX', wetNow.x);
        effect.uniforms.set('u_wetMapZ', wetNow.z);
        effect.uniforms.set('u_wetMapMetre', wetNow.metre);
        effect.textures.set(WET_MAP_TEXTURE, wetNow.ref);
    }
}
