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
import { causticPatternFrame, WATER_CAUSTICS } from '../render/waterCaustics';
import type { Vec3 } from '../types';
import { runtimeTextureRef } from './runtimeTextures';
import type { OpticalField, CausticBodies } from '../water/opticalField';
import { fillWorldUnitDefaults, type BlendedEffect, type Rgba } from './volumeBlending';

/** How a camera is under water. */
export interface UnderwaterState {
    /** How wholly the camera is under the surface, 0 to 1: it ramps in over the first stretch below it, so the cut is not a pop. */
    amount: number;
    /** How far under the surface the camera is, in world units. */
    depth: number;
    /** How fast each colour is absorbed per world unit of water (red first), and the water's density: the numbers of the surface's own material. */
    absorption: [number, number, number];
    density: number;
    /**
     * How much what lies under the water is dimmed by the water its light came down through, 0 to 1: the surface material's
     * `u_bedShade`, so a bed reads the same from beside it as from above. Absent is 1, what water does.
     */
    bedShade?: number;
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
    /** An optical bake is pending. Suppresses procedural caustics until it answers. */
    waveCaustics?: boolean;
    material?: number;
    causticBodies?: CausticBodies | null;
}

type UnderwaterResolver = (eye: Vec3, nearPlane: number, orthographicHalfSpan?: number) => UnderwaterState | null;
const resolvers = new WeakMap<World, UnderwaterResolver>();

/** Installs the world's water query without requiring water in every post-process build. */
export function setUnderwaterResolver(world: World, resolve: UnderwaterResolver | null): void {
    if (resolve) resolvers.set(world, resolve);
    else resolvers.delete(world);
}

/** Samples the water at this view's eye, including a lens that straddles the waterline. */
export function underwaterAt(world: World, eye: Vec3, nearPlane: number, orthographicHalfSpan?: number): UnderwaterState | null {
    return resolvers.get(world)?.(eye, nearPlane, orthographicHalfSpan) ?? null;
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
    if (!effect.uniforms.has('u_bedShade')) effect.uniforms.set('u_bedShade', state.bedShade ?? 1);
    const bodies = !effect.uniforms.has('u_causticStrength') && state.light !== false ? state.causticBodies : null;
    if (bodies) {
        effect.textures.set('u_zoneSurfaceData', runtimeTextureRef('waterSurfaceData', bodies.texture));
        effect.colors.set('u_causticBodyRect', { r: bodies.rect.x, g: bodies.rect.y, b: bodies.rect.z, a: bodies.rect.w });
        effect.colors.set('u_causticBodyRectLow', { r: bodies.rectLow?.x ?? 0, g: bodies.rectLow?.y ?? 0, b: 0, a: 0 });
        effect.colors.set('u_causticBodyOcean', { r: bodies.ocean.x, g: bodies.ocean.y, b: bodies.ocean.z, a: bodies.ocean.w });
    } else {
        effect.colors.set('u_causticBodyOcean', { r: 0, g: 0, b: 0, a: 0 });
    }
    if (!effect.uniforms.has('u_causticStrength')) effect.uniforms.set('u_causticStrength', state.causticStrength);
    if (!effect.uniforms.has('u_causticScale')) effect.uniforms.set('u_causticScale', state.causticScale);
    if (!effect.uniforms.has('u_causticSpeed')) effect.uniforms.set('u_causticSpeed', state.causticSpeed);
    effect.uniforms.set('u_managedSurface', state.level === undefined ? 0 : 1);
    const level = state.level ?? 0;
    const levelHigh = Math.fround(level);
    effect.uniforms.set('u_causticLevel', levelHigh);
    effect.uniforms.set('u_causticLevelLow', level - levelHigh);
    const field = state.opticalField;
    const rect = field?.rect;
    effect.colors.set('u_causticRect', { r: rect?.x ?? 0, g: rect?.y ?? 0, b: rect?.z ?? (state.waveCaustics ? -1 : 0), a: rect?.w ?? 0 });
    if (field) {
        effect.colors.set('u_causticRectLow', { r: field.rectLow?.x ?? 0, g: field.rectLow?.y ?? 0, b: 0, a: 0 });
        effect.textures.set('u_causticField', runtimeTextureRef('waterOpticalSurface', field.texture));
        if (field.surfaceTexture) effect.textures.set('u_lensSurface', runtimeTextureRef('waterLensSurface', field.surfaceTexture));
        effect.uniforms.set('u_causticHeightOrigin', field.heightOrigin ?? 0);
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
    // Added after the blend: without this a metre project walked its shafts two kilometres.
    fillWorldUnitDefaults(new Map([['underwater', effect]]));
}

/** Give the shader a nearby reference for the plane, independent of when the renderer rebases. */
export function anchorUnderwaterPlane(effect: BlendedEffect | undefined, eye: Vec3 | undefined): void {
    if (!effect?.enabled || !eye) return;
    // Keep the shader's references stable through small camera moves.
    const step = 256;
    const x = Math.round(eye.x / step) * step;
    const y = Math.round(eye.y / step) * step;
    const z = Math.round(eye.z / step) * step;
    const scale = effect.uniforms.get('u_causticScale') ?? WATER_CAUSTICS.scale.value * worldUnitScale();
    const { anchor, phase } = causticPatternFrame(x, z, scale);
    effect.colors.set('u_causticPatternAnchor', { r: anchor.x, g: anchor.y, b: anchor.z, a: anchor.w });
    effect.colors.set('u_causticPatternPhase', { r: phase.x, g: phase.y, b: phase.z, a: phase.w });

    const nx = effect.uniforms.get('u_planeNx') ?? 0;
    const ny = effect.uniforms.get('u_planeNy') ?? 1;
    const nz = effect.uniforms.get('u_planeNz') ?? 0;
    const length = Math.hypot(nx, ny, nz);
    if (!(length > 0) || !Number.isFinite(length)) return;

    const highY = Math.fround(y);
    const offset = (effect.uniforms.get('u_planeD') ?? 0) - (nx * x + ny * y + nz * z) / length;
    effect.colors.set('u_waterPlaneAnchor', { r: anchor.x, g: highY, b: anchor.y, a: 1 });
    effect.colors.set('u_waterPlaneAnchorLow', { r: anchor.z, g: y - highY, b: anchor.w, a: offset });
}

/**
 * How far above a surface a camera may be and still have part of its lens under it: its near plane reaches this far ahead of it, and a camera looking down
 * puts the lower edge of that plane below it. Past this the whole lens is in the air.
 */
export function lensReach(nearPlane: number): number {
    return Math.max(nearPlane, 0) * 2.5;
}
