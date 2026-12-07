// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    underwater.ts
 * @brief   What a camera under water sees: the state the water module resolves for a view, and the effect the volumes add.
 *
 * @details Being under water is not authored into a volume: it is a fact about where the camera is. The water module reports it (the camera is this
 *          deep under a surface whose water absorbs like this and glows like that) and this adds an `underwater` effect to whatever the volumes
 *          resolved. The water's surface supplies the optical properties a scene leaves unspecified.
 *          Explicit material and volume overrides apply to individual properties.
 *
 *          The effect itself (its shader and its definition) is registered by the water module: a build with no water has no state to report
 *          and carries none of it.
 */
import type { World } from '../ecs/world';
import { worldUnitScale } from '../ecs/worldUnits';
import { Material } from '../render/material';
import { getEffectDef, uniformInUnits } from './effects';
import type { Vec3 } from '../types';
import { runtimeTextureRef } from './runtimeTextures';
import type { OpticalField, CausticBodies } from '../water/opticalField';
import type { BlendedEffect, Rgba } from './volumeBlending';

/** How a camera is under water. */
export interface UnderwaterState {
    /** How wholly the camera is under the surface, 0 to 1: it ramps in over the first stretch below it, so the cut is not a pop. */
    amount: number;
    /** How far under the surface the camera is, in world units. */
    depth: number;
    /** How fast each colour is absorbed per world unit of water (red first), and the water's density: the numbers of the surface's own material. */
    absorption: [number, number, number];
    density: number;
    /** The colour the water gives back, at the camera's depth, before the light fades with depth. */
    scatter: [number, number, number];
    /** The surface at the camera: its normal (out of the water) and the offset along it (`dot(normal, p) = offset` on the surface). A pixel is under water where its place on the camera's near plane is. */
    plane: [number, number, number, number];
    /** How soft the waterline across the lens is, in world units. */
    band: number;
    /** The Water material's caustics, so the light the camera sees is the light the surface draws. */
    causticStrength: number;
    causticScale: number;
    causticSpeed: number;
    /** Whether the sun's light is drawn through the water (the web on what is seen, the shafts). The quality level turns it off; absent is on. */
    light?: boolean;
    /** Stable rest level for sunlight; the local tangent plane is only for the waterline. */
    level?: number;
    opticalField?: OpticalField | null;
    waveCaustics?: boolean;
    material?: number;
    causticBodies?: CausticBodies | null;
}

type UnderwaterResolver = (eye: Vec3, nearPlane: number) => UnderwaterState | null;
const resolvers = new WeakMap<World, UnderwaterResolver>();

/** Installs the world's water query without requiring water in every post-process build. */
export function setUnderwaterResolver(world: World, resolve: UnderwaterResolver | null): void {
    if (resolve) resolvers.set(world, resolve);
    else resolvers.delete(world);
}

/** Samples the water at this view's eye, including a lens that straddles the waterline. */
export function underwaterAt(world: World, eye: Vec3, nearPlane: number): UnderwaterState | null {
    return resolvers.get(world)?.(eye, nearPlane) ?? null;
}

/**
 * Adds the underwater effect to what the volumes resolved: filled in from the state where the scene authored none of its own, its depth and amount
 * always. Does nothing out of the water.
 */
export function applyUnderwaterToEffects(effects: Map<string, BlendedEffect>, state: UnderwaterState | null): void {
    if (!state || state.amount <= 0) return;
    let effect = effects.get('underwater');
    if (!effect) {
        effect = { enabled: true, uniforms: new Map(), textures: new Map(), colors: new Map() };
        effects.set('underwater', effect);
    }
    if (!effect.enabled) return;
    const colour = (c: [number, number, number]): Rgba => ({ r: c[0], g: c[1], b: c[2], a: 1 });
    // Explicit volume overrides win per parameter. A volume that authors only shafts
    // still inherits the water material's optical settings.
    if (state.material) {
        effect.shader = Material.getShader(state.material);
        for (const [name,value] of Material.getUniforms(state.material)) {
            if (effect.uniforms.has(name) || effect.colors.has(name) || effect.textures.has(name)) continue;
            if (typeof value === 'number') effect.uniforms.set(name, value);
            else if ('__textureRef' in value) effect.textures.set(name, runtimeTextureRef(name, value.textureId));
            else if ('x' in value) effect.colors.set(name, { r: value.x, g: value.y, b: 'z' in value ? value.z : 0, a: 'w' in value ? value.w : 0 });
        }
    }
    if (!effect.colors.has('u_absorption')) effect.colors.set('u_absorption', colour(state.absorption));
    if (!effect.colors.has('u_scatterColor')) effect.colors.set('u_scatterColor', colour(state.scatter));
    if (!effect.uniforms.has('u_density')) effect.uniforms.set('u_density', state.density);
    const bodies = !effect.uniforms.has('u_causticStrength') && state.light !== false ? state.causticBodies : null;
    if (bodies) {
        effect.textures.set('u_zoneSurfaceData', runtimeTextureRef('waterSurfaceData', bodies.texture));
        effect.colors.set('u_causticBodyRect', { r: bodies.rect.x, g: bodies.rect.y, b: bodies.rect.z, a: bodies.rect.w });
        effect.colors.set('u_causticBodyOcean', { r: bodies.ocean.x, g: bodies.ocean.y, b: bodies.ocean.z, a: bodies.ocean.w });
    } else {
        effect.colors.set('u_causticBodyOcean', { r: 0, g: 0, b: 0, a: 0 });
    }
    if (!effect.uniforms.has('u_causticStrength')) effect.uniforms.set('u_causticStrength', state.causticStrength);
    if (!effect.uniforms.has('u_causticScale')) effect.uniforms.set('u_causticScale', state.causticScale);
    if (!effect.uniforms.has('u_causticSpeed')) effect.uniforms.set('u_causticSpeed', state.causticSpeed);
    effect.uniforms.set('u_managedSurface', state.level === undefined ? 0 : 1);
    effect.uniforms.set('u_causticLevel', state.level ?? 0);
    const field = state.opticalField;
    const rect = field?.rect;
    effect.colors.set('u_causticRect', { r: rect?.x ?? 0, g: rect?.y ?? 0, b: rect?.z ?? (state.waveCaustics ? -1 : 0), a: rect?.w ?? 0 });
    if (field) {
        effect.textures.set('u_causticField', runtimeTextureRef('waterOpticalSurface', field.texture));
        if (field.surfaceTexture) effect.textures.set('u_lensSurface', runtimeTextureRef('waterLensSurface', field.surfaceTexture));
        effect.colors.set('u_causticElevation', { r: field.elevation.x, g: field.elevation.y, b: field.elevation.z, a: field.elevation.w });
    }
    if (state.light === false) {
        // No web on what is seen and no walk for shafts; the water keeps the light of open water, which costs nothing to sum.
        effect.uniforms.set('u_causticStrength', 0);
        effect.uniforms.set('u_shaftWalk', 0);
    }
    effect.uniforms.set('u_amount', Math.min(Math.max(state.amount, 0), 1) * (effect.uniforms.get('u_amount') ?? 1));
    effect.uniforms.set('u_cameraDepth', state.depth);
    effect.uniforms.set('u_planeNx', state.plane[0]);
    effect.uniforms.set('u_planeNy', state.plane[1]);
    effect.uniforms.set('u_planeNz', state.plane[2]);
    effect.uniforms.set('u_planeD', state.plane[3]);
    effect.uniforms.set('u_band', state.band);
    // The effect is added here, after the volumes were blended, so the step that gives a blended effect's lengths in the project's
    // units has already run: without this a metre project walked its shafts two kilometres, a hundred times what was meant.
    if (worldUnitScale() !== 1) {
        for (const u of getEffectDef('underwater')?.uniforms ?? []) {
            if (u.worldUnits && !effect.uniforms.has(u.name)) effect.uniforms.set(u.name, uniformInUnits(u).defaultValue);
        }
    }
}

/**
 * How far above a surface a camera may be and still have part of its lens under it: its near plane reaches this far ahead of it, and a camera looking down
 * puts the lower edge of that plane below it. Past this the whole lens is in the air.
 */
export function lensReach(nearPlane: number): number {
    return Math.max(nearPlane, 0) * 2.5;
}
