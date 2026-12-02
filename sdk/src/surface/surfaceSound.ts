// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    surfaceSound.ts
 * @brief   The sound a touched point makes: its material's footstep or impact event, played where it was touched.
 */
import type { App } from '../app/app';
import type { Entity } from '../types';
import { SoundEvents, type SoundEventEmitter } from '../audio/SoundEventPlayback';
import { groundSurfaceAt } from './surface';
import type { PhysicalMaterialData } from './physicalMaterial';

/** Which of a material's two sounds. */
export type SurfaceSoundKind = 'footstep' | 'impact';

const emitters = new WeakMap<App, Map<string, Promise<SoundEventEmitter | null>>>();

function emitterFor(app: App, ref: string): Promise<SoundEventEmitter | null> {
    let byRef = emitters.get(app);
    if (!byRef) emitters.set(app, byRef = new Map());
    let pending = byRef.get(ref);
    if (!pending) {
        pending = app.hasResource(SoundEvents) ? app.getResource(SoundEvents).load(ref).catch(() => null) : Promise.resolve(null);
        byRef.set(ref, pending);
    }
    return pending;
}

/**
 * Play what (x, y, z) sounds like to @p kind of touch: the footstep or impact event of the material there, at that point. True when a sound
 * was asked for; false when the point has no material, the material has no sound of that kind, or the material is still loading (the next
 * touch answers). Spatial events play from the point, so a step far from the listener is quiet.
 * @experimental
 */
export function playSurfaceSound(app: App, kind: SurfaceSoundKind, x: number, y: number, z: number, hit: Entity | null = null): boolean {
    const found = groundSurfaceAt(app, x, y, z, hit);
    return found !== null && playMaterialSound(app, found.material, kind, x, y, z);
}

/** {@link playSurfaceSound} for a material already in hand: what a caller that has asked the ground once plays without asking again. @experimental */
export function playMaterialSound(app: App, material: PhysicalMaterialData, kind: SurfaceSoundKind, x: number, y: number, z: number): boolean {
    const ref = material[kind];
    if (!ref) return false;
    void emitterFor(app, ref).then(emitter => emitter && !emitter.disposed && emitter.trigger({ x, y, z }));
    return true;
}
