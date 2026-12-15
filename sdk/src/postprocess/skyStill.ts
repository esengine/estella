// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  skyStill.ts
 * @brief A still sky baked into a 2048x1024 panorama an eighth per frame; live until complete.
 */
import { Renderer, deviceGeneration, type RenderTargetHandle } from '../render/renderer';
import { Material, type MaterialHandle, type ShaderHandle } from '../render/material';
import { getResourceManager } from '../wasm/resourceManager';
import { stillSkyBake } from './customSky';
import type { BlendedEffect } from './volumeBlending';
import { runtimeTextureRef } from './runtimeTextures';

export const SKY_STILL_WIDTH = 2048;
export const SKY_STILL_HEIGHT = 1024;
export const SKY_STILL_STRIPS = 8;

/** Not part of what the panorama shows: read where it is read, or not by the sky at all. */
const UNBAKED = new Set(['u_intensity', 'u_lightScene', 'u_skyCapture', 'u_skyStillOn', 'u_sceneCoverage']);

export interface StillSun {
    direction: [number, number, number];
    radiance: [number, number, number];
}

const DARK: StillSun = { direction: [0, 1, 0], radiance: [0, 0, 0] };
let sceneSun: StillSun | null = null;

interface Baker {
    target: RenderTargetHandle;
    texture: number;
    generation: number;
    material: MaterialHandle;
    shader: ShaderHandle;
    key: string;
    next: number;
    frame: number;
    last: number;
    failed: boolean;
}

const bakers = new Map<string, Baker>();
let wanted = false;
let frame = 0;

/** Whether the quality level asks for still skies to be read from their panorama (QualityProfile.stillSky). */
export function setSkyStillWanted(on: boolean): void {
    wanted = on;
}

/** Avoid reading ECS lights for views that have never requested a panorama. */
export function wantsStillSun(): boolean {
    return wanted && bakers.size > 0;
}

/** Snapshot the light alongside the previous view's selected direction. */
export function noteSkyStillFrame(sun: StillSun | null = null): void {
    sceneSun = sun;
    frame++;
}

function ready(type: string, make: () => ShaderHandle): Baker | null {
    let baker = bakers.get(type);
    if (baker && baker.generation !== deviceGeneration()) { bakers.delete(type); baker = undefined; }
    if (baker) return baker.failed ? null : baker;
    const target = Renderer.createRenderTarget(SKY_STILL_WIDTH, SKY_STILL_HEIGHT, 2 | 4);
    const id = target ? Renderer.getTargetTexture(target) : 0;
    const texture = id ? getResourceManager()?.wrapDeviceTexture?.(id, SKY_STILL_WIDTH, SKY_STILL_HEIGHT) ?? 0 : 0;
    const shader = texture ? make() : 0;
    if (!shader) {
        if (target) Renderer.releaseRenderTarget(target);
        return null;
    }
    baker = { target, texture, generation: deviceGeneration(), material: Material.create({ shader }), shader, key: '', next: 0, frame: -1, last: 0, failed: false };
    bakers.set(type, baker);
    return baker;
}

function keyOf(sky: BlendedEffect): string {
    let key = '';
    for (const [name, value] of [...sky.uniforms].sort(([a], [b]) => a.localeCompare(b))) if (!UNBAKED.has(name)) key += `${name}=${value};`;
    for (const [name, c] of [...sky.colors].sort(([a], [b]) => a.localeCompare(b))) {
        if (name === 'u_skyStillSun' || name === 'u_skyStillLight') continue;
        key += `${name}=${c.r},${c.g},${c.b},${c.a};`;
    }
    return key;
}

export function stillSkyKey(type: string, sky: BlendedEffect, suns: string): string | undefined {
    if (!stillSkyBake(type)) return undefined;
    return `${keyOf(sky)}u_intensity=${sky.uniforms.get('u_intensity') ?? 1};${suns}`;
}

function bakeStrip(b: Baker, sky: BlendedEffect, sun: StillSun): void {
    // A strip waits in the renderer while its program compiles: the next is asked for, and counted, only once it has drawn.
    const state = b.last ? Renderer.bakeState(b.last) : 1;
    if (state < 0) { b.failed = true; return; }
    if (state === 0) return;
    b.last = 0;
    if (b.next === SKY_STILL_STRIPS) return;
    for (const [name, value] of sky.uniforms) if (!UNBAKED.has(name)) Material.setUniform(b.material, name, value);
    for (const [name, c] of sky.colors) {
        if (name !== 'u_skyStillSun') Material.setUniform(b.material, name, { x: c.r, y: c.g, z: c.b, w: c.a });
    }
    const h = SKY_STILL_HEIGHT / SKY_STILL_STRIPS;
    b.last = Renderer.bakeMaterial(b.material, b.shader, b.target, 0, b.next * h, SKY_STILL_WIDTH, h, [...sun.direction, 0], [SKY_STILL_WIDTH, SKY_STILL_HEIGHT, 0, 0]);
    if (!b.last) { b.failed = true; return; }
    b.next++;
}

/**
 * The still skies among the effects a view resolved: a strip of each one's panorama is drawn while it is not whole (once a frame,
 * whichever view asks first), and its pass is told to read the panorama once it is.
 */
export function applySkyStill(effects: Map<string, BlendedEffect>, selected?: StillSun['direction'] | null): void {
    for (const [type, sky] of effects) {
        const make = sky.enabled ? stillSkyBake(type) : undefined;
        if (!make) continue;
        const b = wanted ? ready(type, make) : null;
        // The first frame has no selection yet. Do not queue a placeholder strip.
        if (!b || (selected === undefined && Renderer.hasPrimarySun())) {
            sky.uniforms.set('u_skyStillOn', 0);
            continue;
        }
        // The renderer selects a direction per camera. A shader-side check
        // rejects stale or differently modulated light before reading the cache.
        const sun = selected === null || !sceneSun ? DARK : { direction: selected ?? sceneSun.direction, radiance: sceneSun.radiance };
        const [x, y, z] = sun.direction;
        const [r, g, blue] = sun.radiance;
        const key = `${keyOf(sky)}sun=${sun.direction};light=${sun.radiance};`;
        sky.colors.set('u_skyStillSun', { r: x, g: y, b: z, a: 0 });
        sky.colors.set('u_skyStillLight', { r, g, b: blue, a: 0 });
        // One target per type. A second view with a different sky must not
        // restart the first view's bake or sample a panorama made for it.
        if (b.frame !== frame) {
            b.frame = frame;
            if (key !== b.key) { b.key = key; b.next = 0; }
            if (b.last || b.next < SKY_STILL_STRIPS) bakeStrip(b, sky, sun);
        }
        const whole = key === b.key && !b.failed && !b.last && b.next === SKY_STILL_STRIPS;
        sky.textures.set('u_skyStill', runtimeTextureRef(`skyStill:${type}`, b.texture));
        sky.uniforms.set('u_skyStillOn', whole ? 1 : 0);
    }
}

/** Lets the panoramas go: a device lost, an app shut down, a test. */
export function resetSkyStill(): void {
    for (const b of bakers.values()) if (b.target) Renderer.releaseRenderTarget(b.target);
    bakers.clear();
    sceneSun = null;
}
