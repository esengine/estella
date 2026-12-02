// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    surfaceEffect.ts
 * @brief   What a touched point shows: its material's footstep or impact effect, spawned where it was touched.
 *
 * @details An effect is a prefab, the engine's way of composing things: a particle burst, a bullet-hole quad, a light, a sound, all
 *          in one. Its local +Y axis is turned onto the surface normal, so sparks spray off the surface and a flat mesh lies on it.
 *          Give its root an `EffectLifetime` so it cleans itself up. The prefab is prepared once, on the first touch that wants it, and
 *          spawns on the frame it is ready; every touch after that spawns on the line that asked.
 */
import type { App } from '../app/app';
import type { Entity, Vec3 } from '../types';
import { Transform, type TransformData } from '../ecs/component';
import { Prefabs, type PreparedSpawnable } from '../prefab/prefabServer';
import { q } from '../math/quat';
import { log } from '../util/logger';
import { groundSurfaceAt, type GroundSurface } from './surface';
import type { PhysicalMaterialData } from './physicalMaterial';
import { playMaterialSound } from './surfaceSound';

/** Which of a material's two effects. */
export type SurfaceEffectKind = 'footstep' | 'impact';

const UP: Vec3 = { x: 0, y: 1, z: 0 };

const prepared = new WeakMap<App, Map<string, Promise<PreparedSpawnable | null>>>();

function prefabFor(app: App, ref: string): Promise<PreparedSpawnable | null> {
    let byRef = prepared.get(app);
    if (!byRef) prepared.set(app, byRef = new Map());
    let pending = byRef.get(ref);
    if (!pending) {
        // Before the prefab server exists this is "not yet": the effect of this touch is dropped, and the next one asks again.
        if (!app.hasResource(Prefabs)) return Promise.resolve(null);
        pending = app.getResource(Prefabs).prepare(ref).catch(error => {
            log.warn('surface', `the effect ${ref} cannot be loaded: ${String(error)}`);
            return null;
        });
        byRef.set(ref, pending);
    }
    return pending;
}

/**
 * Spawn @p material's effect of @p kind at (x, y, z), its +Y turned onto @p normal (up when none is given). True when an effect was
 * asked for; false when the material has none of that kind. The effect appears when its prefab is ready.
 * @experimental
 */
export function playMaterialEffect(app: App, material: PhysicalMaterialData, kind: SurfaceEffectKind,
    x: number, y: number, z: number, normal: Vec3 = UP): boolean {
    const ref = kind === 'footstep' ? material.footstepEffect : material.impactEffect;
    if (!ref) return false;
    const rotation = q.rotationTo(UP, normal);
    void prefabFor(app, ref).then(prefab => {
        if (!prefab) return;
        let root: Entity;
        try { root = prefab.spawn().root; } catch (error) { log.warn('surface', `the effect ${ref} cannot be spawned: ${String(error)}`); return; }
        app.world.update(root, Transform, (d: TransformData) => { d.position = { x, y, z }; d.rotation = { ...rotation }; });
    });
    return true;
}

/** {@link playMaterialEffect} for the material at a point: what a caller that has only where it touched plays. @experimental */
export function playSurfaceEffect(app: App, kind: SurfaceEffectKind, x: number, y: number, z: number,
    options: { hit?: Entity | null; normal?: Vec3 } = {}): boolean {
    const found = groundSurfaceAt(app, x, y, z, options.hit ?? null);
    return found !== null && playMaterialEffect(app, found.material, kind, x, y, z, options.normal);
}

/** A cast hit as the queries give it: where, which way the surface faced, and what it is made of when that says. */
export interface ImpactHit {
    entity?: Entity;
    x: number; y: number; z: number;
    normalX: number; normalY: number; normalZ: number;
    surface?: GroundSurface;
}

/**
 * Everything a strike shows and says on what it hit: the material's impact sound at the point and its impact effect turned onto the
 * surface. What a shot calls with its ray hit. True when the thing hit said what it is made of and had a sound or an effect to give.
 * @experimental
 */
export function playSurfaceImpact(app: App, hit: ImpactHit): boolean {
    const found = hit.surface ?? groundSurfaceAt(app, hit.x, hit.y, hit.z, hit.entity ?? null);
    if (!found) return false;
    const sound = playMaterialSound(app, found.material, 'impact', hit.x, hit.y, hit.z);
    const effect = playMaterialEffect(app, found.material, 'impact', hit.x, hit.y, hit.z, { x: hit.normalX, y: hit.normalY, z: hit.normalZ });
    return sound || effect;
}
