// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  skyStill.ts
 * @brief A still sky baked into a 2048x1024 panorama an eighth per frame; live until complete.
 */
import { Renderer, type RenderTargetHandle } from '../render/renderer';
import { Derived, readSource } from '../render/derivedState';
import { textureRevision } from '../render/textureSource';
import { DeviceSource } from '../render/deviceSource';
import { Material, type MaterialHandle, type ShaderHandle, type UniformValue } from '../render/material';
import { getResourceManager } from '../wasm/resourceManager';
import { stillSkyBake } from './customSky';
import type { BlendedEffect } from './volumeBlending';
import { runtimeTextureHandle, runtimeTextureRef } from './runtimeTextures';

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
    material: MaterialHandle;
    shader: ShaderHandle;
    key: string;
    next: number;
    last: number;
    failed: boolean;
}

interface SkyCache {
    frame: number;
    key: string;
    stable: boolean;
    /** The panorama's target and material, made again on a new device. */
    baker?: Derived<Baker | null>;
}

const caches = new Map<string, SkyCache>();
let wanted = false;
let frame = 0;

/** Whether the quality level asks for still skies to be read from their panorama (QualityProfile.stillSky). */
export function setSkyStillWanted(on: boolean): void {
    wanted = on;
}

/** Avoid reading ECS lights for views that have never requested a panorama. */
export function wantsStillSun(): boolean {
    return wanted && caches.size > 0;
}

/** Snapshot the light alongside the previous view's selected direction. */
export function noteSkyStillFrame(sun: StillSun | null = null): void {
    sceneSun = sun;
    frame++;
}

function ready(cache: SkyCache, make: () => ShaderHandle): Baker | null {
    const baker = (cache.baker ??= new Derived<Baker | null>(() => makeBaker(make), releaseBaker)).get();
    return baker && !baker.failed ? baker : null;
}

function releaseBaker(b: Baker): void {
    Renderer.releaseRenderTarget(b.target);
    getResourceManager()?.releaseTexture(b.texture);
    Material.release(b.material);
}

function makeBaker(make: () => ShaderHandle): Baker | null {
    // What is drawn into it lasts as long as the device does.
    readSource(DeviceSource);
    const target = Renderer.createRenderTarget(SKY_STILL_WIDTH, SKY_STILL_HEIGHT, 2 | 4);
    const id = target ? Renderer.getTargetTexture(target) : 0;
    const texture = id ? getResourceManager()?.wrapDeviceTexture?.(id, SKY_STILL_WIDTH, SKY_STILL_HEIGHT) ?? 0 : 0;
    const shader = texture ? make() : 0;
    if (!shader) {
        if (target) Renderer.releaseRenderTarget(target);
        return null;
    }
    return { target, texture, material: Material.create({ shader }), shader, key: '', next: 0, last: 0, failed: false };
}

function keyOf(sky: BlendedEffect): string {
    let key = '';
    for (const [name, value] of [...sky.uniforms].sort(([a], [b]) => a.localeCompare(b))) if (!UNBAKED.has(name)) key += `${name}=${value};`;
    for (const [name, c] of [...sky.colors].sort(([a], [b]) => a.localeCompare(b))) {
        if (name === 'u_skyStillSun' || name === 'u_skyStillLight') continue;
        key += `${name}=${c.r},${c.g},${c.b},${c.a};`;
    }
    for (const [name, ref] of sky.textures) {
        // The texture's content too: one written again under the same reference is baked again.
        if (name !== 'u_skyStill') key += `${name}=${ref}@${textureRevision(runtimeTextureHandle(ref) ?? 0)};`;
    }
    return key;
}

export function stillSkyKey(type: string, sky: BlendedEffect, suns: string): string | undefined {
    if (!stillSkyBake(type)) return undefined;
    return `${keyOf(sky)}u_intensity=${sky.uniforms.get('u_intensity') ?? 1};${suns}`;
}

function bindPanorama(material: MaterialHandle, sky: BlendedEffect, sun: StillSun): void {
    // Replace the whole set so leaving a local volume restores shader defaults.
    const uniforms: Record<string, UniformValue> = Object.create(null);
    for (const [name, value] of sky.uniforms) if (!UNBAKED.has(name)) uniforms[name] = value;
    for (const [name, c] of sky.colors) {
        if (name !== 'u_skyStillSun') uniforms[name] = { x: c.r, y: c.g, z: c.b, w: c.a };
    }
    for (const [name, ref] of sky.textures) {
        const textureId = runtimeTextureHandle(ref);
        if (textureId) uniforms[name] = { __textureRef: true, textureId };
    }
    const [r, g, blue] = sun.radiance;
    uniforms.u_skyStillLight = { x: r, y: g, z: blue, w: 0 };
    Material.applyState(material, { uniforms });
}

function bakeStrip(b: Baker, sky: BlendedEffect, sun: StillSun): void {
    // A strip waits in the renderer while its program compiles: the next is asked for, and counted, only once it has drawn.
    const state = b.last ? Renderer.bakeState(b.last) : 1;
    if (state < 0) { b.failed = true; return; }
    if (state === 0) return;
    b.last = 0;
    if (b.next === SKY_STILL_STRIPS) return;
    // All strips share one key. Wait for the previous draw before changing its material.
    if (b.next === 0) bindPanorama(b.material, sky, sun);
    const h = SKY_STILL_HEIGHT / SKY_STILL_STRIPS;
    b.last = Renderer.bakeMaterial(b.material, b.shader, b.target, 0, b.next * h, SKY_STILL_WIDTH, h, [...sun.direction, 0], [SKY_STILL_WIDTH, SKY_STILL_HEIGHT, 0, 0]);
    if (!b.last) { b.failed = true; return; }
    b.next++;
}

/**
 * The still skies among the effects a view resolved: a strip of each one's panorama is drawn while it is not whole (once a frame,
 * whichever view asks first), and its pass is told to read the panorama once it is.
 */
export function applySkyStill(effects: Map<string, BlendedEffect>, selected?: StillSun['direction'] | null,
                              resolveTextures?: (type: string, sky: BlendedEffect) => boolean): void {
    for (const [type, sky] of effects) {
        const make = sky.enabled ? stillSkyBake(type) : undefined;
        if (!make) continue;
        sky.uniforms.set('u_skyStillOn', 0);
        sky.colors.delete('u_skyStillSun');
        sky.colors.delete('u_skyStillLight');
        sky.textures.delete('u_skyStill');
        if (!wanted || (resolveTextures && !resolveTextures(type, sky))) continue;
        let cache = caches.get(type);
        if (!cache) {
            cache = { frame: -1, key: '', stable: false };
            caches.set(type, cache);
        }
        // The first frame has no selection yet. Do not queue a placeholder strip.
        if (selected === undefined && Renderer.hasPrimarySun()) continue;
        // The renderer selects a direction per camera. A shader-side check
        // rejects stale or differently modulated light before reading the cache.
        const sun = selected === null || !sceneSun ? DARK : { direction: selected ?? sceneSun.direction, radiance: sceneSun.radiance };
        const key = `${keyOf(sky)}sun=${sun.direction};light=${sun.radiance};`;
        // Only the first view advances the candidate. A clock or a changing
        // volume can invalidate strip zero every frame, so wait for the same
        // inputs on consecutive frames before allocating a target or drawing.
        const firstView = cache.frame !== frame;
        if (firstView) {
            cache.stable = cache.frame === frame - 1 && cache.key === key;
            cache.frame = frame;
            cache.key = key;
        }
        if (!cache.stable || cache.key !== key) continue;
        const b = ready(cache, make);
        if (!b) continue;
        if (firstView) {
            if (key !== b.key) { b.key = key; b.next = 0; }
            if (b.last || b.next < SKY_STILL_STRIPS) bakeStrip(b, sky, sun);
        }
        if (b.failed || b.last || b.next !== SKY_STILL_STRIPS || b.key !== key) continue;
        const [x, y, z] = sun.direction;
        const [r, g, blue] = sun.radiance;
        sky.colors.set('u_skyStillSun', { r: x, g: y, b: z, a: 0 });
        sky.colors.set('u_skyStillLight', { r, g, b: blue, a: 0 });
        sky.textures.set('u_skyStill', runtimeTextureRef(`skyStill:${type}`, b.texture));
        sky.uniforms.set('u_skyStillOn', 1);
    }
}

/** Lets the panoramas go: a device lost, an app shut down, a test. */
export function resetSkyStill(): void {
    for (const { baker } of caches.values()) baker?.release();
    caches.clear();
    sceneSun = null;
}
