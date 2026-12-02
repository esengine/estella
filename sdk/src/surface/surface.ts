// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    surface.ts
 * @brief   What a point of the world is made of: one question, answered the same for a ray's hit, a footstep and a bullet.
 *
 * @details {@link groundSurfaceAt} takes where something touched and, if it knows, the entity it touched. The entity's own
 *          {@link SurfaceMaterial} answers first; a ground that is painted (terrain) answers by its layers; anything else may register
 *          a resolver. The answer is a physical material (physicalMaterial.ts), so friction, the surface name and the sounds come from
 *          one authored place whichever way it was found.
 *
 *          Materials are files, so the first ask for one starts its load and answers nothing; every later ask answers from memory.
 *          {@link preloadSurfaces} loads every material the scene names, which is what a game does while its level loads.
 */
import type { App } from '../app/app';
import type { Entity } from '../types';
import { defineComponent, Sprite, Transform, type SpriteData, type TransformData } from '../ecs/component';
import { coveredGround, coversPoint } from '../render/coverFade';
import { Assets } from '../asset/AssetPlugin';
import { log } from '../util/logger';
import { parsePhysicalMaterial, type PhysicalMaterialData } from './physicalMaterial';

/** The fields of the `SurfaceMaterial` component. @experimental */
export interface SurfaceMaterialData {
    /** The physical material (`.esphysmat`) this entity is made of. */
    material: string;
    enabled: boolean;
    /** On a sprite that is a floor: the covered ground is the ellipse inside the sprite's rectangle, not the whole of it. */
    round: boolean;
    /** On a sprite that is a floor: ground around its edge that counts as on it, in world units. */
    margin: number;
}

/**
 * Says what this entity is made of, for whatever asks what a ray or a foot touched: a collider, a mesh, a sprite that is a floor.
 *
 * @experimental
 */
export const SurfaceMaterial = defineComponent<SurfaceMaterialData>('SurfaceMaterial', { material: '', enabled: true, round: false, margin: 0 }, {
    assetFields: [{ field: 'material', type: 'physical-material' }],
    fields: {
        material: { tooltip: 'The physical material this is made of: its surface name, its footstep and impact sounds, and how it grips and bounces.' },
        round: { tooltip: "On a sprite that is a floor: the covered ground is the ellipse inside the sprite's rectangle and not the whole of it." },
        margin: { min: 0, step: 1, unit: 'wu', tooltip: "On a sprite that is a floor: ground around the sprite's edge that counts as on it." },
    },
});

/** A touched point's material, and where the answer came from. @experimental */
export interface GroundSurface {
    /** The material's asset reference. */
    ref: string;
    material: PhysicalMaterialData;
    /** The entity whose component or layers named it. */
    entity: Entity | null;
}

/** Answers for a world point; null when this resolver knows nothing about it. */
export type SurfaceResolver = (x: number, y: number, z: number, hit: Entity | null) => { ref: string; material: PhysicalMaterialData; entity: Entity | null } | null;

interface State {
    materials: Map<string, PhysicalMaterialData | null>;
    loading: Map<string, Promise<PhysicalMaterialData | null>>;
    resolvers: SurfaceResolver[];
}

const states = new WeakMap<App, State>();

function stateOf(app: App): State {
    let s = states.get(app);
    if (!s) states.set(app, s = { materials: new Map(), loading: new Map(), resolvers: [] });
    return s;
}

/**
 * Load a physical material by reference, once. A file that is missing or is no material answers null, and says so once in the log.
 * @experimental
 */
export function loadPhysicalMaterial(app: App, ref: string): Promise<PhysicalMaterialData | null> {
    const s = stateOf(app);
    if (s.materials.has(ref)) return Promise.resolve(s.materials.get(ref)!);
    const pending = s.loading.get(ref);
    if (pending) return pending;
    // A game's first frames can come before its assets do: that is "not yet", asked again later, and must not be remembered as "no".
    if (!app.hasResource(Assets)) return Promise.resolve(null);
    const assets = app.getResource(Assets);
    const run = (async () => {
        try {
            return parsePhysicalMaterial(JSON.parse(await assets.fetchText(ref)));
        } catch (error) {
            log.warn('surface', `physical material ${ref} cannot be read: ${String(error)}`);
            return null;
        }
    })().then(material => {
        s.materials.set(ref, material);
        s.loading.delete(ref);
        return material;
    });
    s.loading.set(ref, run);
    return run;
}

/** Load every physical material a {@link SurfaceMaterial} in the world names. Resolves once they are all in memory. @experimental */
export async function preloadSurfaces(app: App): Promise<void> {
    const refs = new Set<string>();
    for (const e of app.world.getEntitiesWithComponents([SurfaceMaterial])) {
        const data = app.world.get(e as Entity, SurfaceMaterial) as SurfaceMaterialData;
        if (data.enabled && data.material) refs.add(data.material);
    }
    await Promise.all([...refs].map(ref => loadPhysicalMaterial(app, ref)));
}

/**
 * Let something else answer for a point: a terrain by its painted layers, a game by its own tiles. Resolvers are asked in the order they
 * were added, after the entity's own {@link SurfaceMaterial}; the first answer wins. Returns the call that removes it.
 * @experimental
 */
export function registerSurfaceResolver(app: App, resolver: SurfaceResolver): () => void {
    const list = stateOf(app).resolvers;
    list.push(resolver);
    return () => { const at = list.indexOf(resolver); if (at >= 0) list.splice(at, 1); };
}

/** The material a resolver names by reference, once it is loaded; starts the load when it is not. */
export function resolveMaterialRef(app: App, ref: string): PhysicalMaterialData | null {
    const s = stateOf(app);
    if (s.materials.has(ref)) return s.materials.get(ref)!;
    void loadPhysicalMaterial(app, ref);
    return null;
}

/**
 * What the world is made of at (x, y, z), where @p hit is the entity that was touched there, if the caller knows (a ray's, a contact's).
 * Null when nothing says: no material on the entity, no resolver with an answer, or the material still loading (asked again later it answers).
 * @experimental
 */
export function groundSurfaceAt(app: App, x: number, y: number, z: number, hit: Entity | null = null): GroundSurface | null {
    if (hit !== null && app.world.valid(hit) && app.world.has(hit, SurfaceMaterial)) {
        const own = app.world.get(hit, SurfaceMaterial) as SurfaceMaterialData;
        if (own.enabled && own.material) {
            const material = resolveMaterialRef(app, own.material);
            if (material) return { ref: own.material, material, entity: hit };
        }
    }
    for (const resolver of stateOf(app).resolvers) {
        const answer = resolver(x, y, z, hit);
        if (answer) return answer;
    }
    return hit === null ? spriteGroundAt(app, x, y) : null;
}

/**
 * The floor a point of a top-down game is on: the highest sprite layer of the sprites with a {@link SurfaceMaterial} whose covered ground
 * holds the point. A point query only; a thing that was touched is asked by its own material.
 */
function spriteGroundAt(app: App, x: number, y: number): GroundSurface | null {
    const world = app.world;
    let best: (GroundSurface & { layer: number }) | null = null;
    for (const e of world.getEntitiesWithComponents([SurfaceMaterial, Sprite, Transform])) {
        const entity = e as Entity;
        const own = world.get(entity, SurfaceMaterial) as SurfaceMaterialData;
        if (!own.enabled || !own.material) continue;
        const sprite = world.get(entity, Sprite) as SpriteData;
        if (best && sprite.layer < best.layer) continue;
        const ground = coveredGround(sprite, world.get(entity, Transform) as TransformData);
        if (!coversPoint(x, y, ground.centre, ground.half, own.margin, own.round)) continue;
        const material = resolveMaterialRef(app, own.material);
        if (material) best = { ref: own.material, material, entity, layer: sprite.layer };
    }
    return best && { ref: best.ref, material: best.material, entity: best.entity };
}
