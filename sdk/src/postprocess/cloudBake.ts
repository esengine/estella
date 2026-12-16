// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  cloudBake.ts
 * @brief Baked Clouds: a dome panorama ray-marched a sixteenth per frame and looked up by direction.
 * @details R is direct scattering, A transmittance. Planet skies and orthographic views still march, since a
 *          panorama has one origin.
 */
import { Renderer, type RenderTargetHandle } from '../render/renderer';
import { Derived, readSource } from '../render/derivedState';
import { textureRevision } from '../render/textureSource';
import { DeviceSource } from '../render/deviceSource';
import { Material, type MaterialHandle, type ShaderHandle } from '../render/material';
import { getResourceManager } from '../wasm/resourceManager';
import { getEffectDef, postProcessEffects, uniformInUnits } from './effects';
import type { BlendedEffect } from './volumeBlending';
import { runtimeTextureRef } from './runtimeTextures';
import { skyParamsOf, skySunOf } from './skyEnvironment';
import type { QualitySettingValues } from '../render/qualitySettings/index';
import { CLOUD_QUALITY } from './qualityParams';
import { skyClockRevision } from './skyClock';
import { CLOUD_MASKS, CLOUD_SUN_HISTORY_COSINE, cloudAnchorCut, cloudAnchorOf, cloudWeatherCut, cloudGeometryKey, emptyCloudView, skyCloudCoverage, skyCloudOvercast, type CloudAnchor, type CloudWeather } from './cloudShadowParams';

/** The panorama's side, in texels. */
export const CLOUD_PANORAMA_SIZE = 512;
/** Strips the panorama is drawn in, one a frame. */
export const CLOUD_PANORAMA_STRIPS = 16;

/** The panorama texel a direction above the horizon is read from, as the shaders take it (0..1 each way). */
export function cloudPanoramaUv(dir: readonly [number, number, number]): [number, number] {
    const k = 1 / (1 + Math.max(dir[1], 0));
    return [dir[0] * k * 0.5 + 0.5, dir[2] * k * 0.5 + 0.5];
}

/** The direction a panorama texel stands for, as the bake works it out: the inverse of {@link cloudPanoramaUv} on the dome. */
export function cloudPanoramaDir(u: number, v: number): [number, number, number] {
    let px = u * 2 - 1;
    let py = v * 2 - 1;
    let r2 = px * px + py * py;
    if (r2 > 1) { const r = Math.sqrt(r2); px /= r; py /= r; r2 = 1; }
    return [2 * px / (1 + r2), (1 - r2) / (1 + r2), 2 * py / (1 + r2)];
}

interface CloudSample {
    anchor: CloudAnchor;
    weather: CloudWeather;
    sun: [number, number, number];
}

interface Baker {
    target: RenderTargetHandle;
    texture: number;
    material: MaterialHandle;
    shader: ShaderHandle;
    next: number;
    whole: boolean;
    identical: number;
    values: Map<string, number>;
    last: number;
    failed: boolean;
    samples: CloudSample[];
    maskKey: string;
    geometryKey: string;
    clockRevision: number;
}

/** The panorama's target and material, made again on a new device. */
const baker = new Derived<Baker | null>(makeBaker, (b) => {
    Renderer.releaseRenderTarget(b.target);
    getResourceManager()?.releaseTexture(b.texture);
    Material.release(b.material);
});
let frame = 0;
let bakedFrame = -1;
let lightSun: [number, number, number] | null = null;

/** Advances the bake clock and provides a sun for hosts that cannot report their rendered one. */
export function noteCloudBakeFrame(sun: [number, number, number] | null): void {
    lightSun = sun;
    frame++;
}

function ready(): Baker | null {
    const b = baker.get();
    return b && !b.failed ? b : null;
}

function makeBaker(): Baker | null {
    // What is drawn into it lasts as long as the device does.
    readSource(DeviceSource);
    const make = postProcessEffects.createSkyCloudsBake;
    if (!make) return null;
    const target = Renderer.createRenderTarget(CLOUD_PANORAMA_SIZE, CLOUD_PANORAMA_SIZE, 2);
    const id = target ? Renderer.getTargetTexture(target) : 0;
    const texture = id ? getResourceManager()?.wrapDeviceTexture?.(id, CLOUD_PANORAMA_SIZE, CLOUD_PANORAMA_SIZE) ?? 0 : 0;
    const shader = texture ? make() : 0;
    if (!shader) {
        if (target) Renderer.releaseRenderTarget(target);
        return null;
    }
    return {
        target, texture, material: Material.create({ shader }), shader,
        next: 0, whole: false, identical: 0, values: new Map(), last: 0, failed: false, samples: [], maskKey: '', geometryKey: '', clockRevision: -1,
    };
}

function bakeStrip(b: Baker, sky: BlendedEffect, masks: readonly [number, number], sample: CloudSample,
    level?: Readonly<QualitySettingValues>): void {
    // A strip waits in the renderer while its program compiles: the next is asked for, and counted, only once it has drawn.
    const state = b.last ? Renderer.bakeState(b.last) : 1;
    if (state < 0) { b.failed = true; return; }
    if (state === 0) return;
    b.last = 0;
    b.whole = b.samples.length === CLOUD_PANORAMA_STRIPS;
    // Quality changes invalidate the sweep. Bind only after the previous draw has finished.
    if (!b.samples.length) {
        for (const { key, name, high } of CLOUD_QUALITY) {
            const value = level?.[key] ?? high;
            if (b.values.get(name) === value) continue;
            b.values.set(name, value);
            Material.setUniform(b.material, name, value);
        }
    }
    const previous = b.samples[(b.next + CLOUD_PANORAMA_STRIPS - 1) % CLOUD_PANORAMA_STRIPS];
    // History tolerates small changes, but skipping a draw needs an exact match
    // across the entire dome. Mask contents can change behind a stable handle.
    let same = !!previous && !masks[0] && !masks[1]
        && previous.anchor.x === sample.anchor.x && previous.anchor.z === sample.anchor.z
        && previous.sun.every((value, i) => value === sample.sun[i]);
    for (const u of getEffectDef('skyAtmosphere')?.uniforms ?? []) {
        if (u.name === 'u_cloudPanoramaOn') continue; // Output of this pass.
        const value = sky.uniforms.get(u.name) ?? uniformInUnits(u).defaultValue;
        if (b.values.get(u.name) === value) continue;
        same = false;
        b.values.set(u.name, value);
        Material.setUniform(b.material, u.name, value);
    }
    if (same && b.identical === CLOUD_PANORAMA_STRIPS) return;
    b.identical = same ? b.identical + 1 : 1;
    for (const [index, [name]] of CLOUD_MASKS.entries()) {
        const textureId = masks[index]!;
        if (b.values.get(name) === textureId) continue;
        b.values.set(name, textureId);
        Material.setUniform(b.material, name, { __textureRef: true, textureId });
    }
    const h = CLOUD_PANORAMA_SIZE / CLOUD_PANORAMA_STRIPS;
    b.last = Renderer.bakeMaterial(b.material, b.shader, b.target, 0, b.next * h, CLOUD_PANORAMA_SIZE, h,
        [...sample.sun, 0], [CLOUD_PANORAMA_SIZE, CLOUD_PANORAMA_SIZE, sample.anchor.x, sample.anchor.z]);
    if (!b.last) { b.failed = true; return; }
    b.samples[b.next] = sample;
    b.next = (b.next + 1) % CLOUD_PANORAMA_STRIPS;
}

/**
 * Sky Atmosphere's Baked Clouds for the effects a view resolved: a strip of the panorama is drawn (once a frame, whichever view asks first)
 * and the cloud pass is told to read it, once every strip has been drawn. `eye` is the view's position, `masks` are the resolved texture handles.
 */
export function applyCloudBake(effects: Map<string, BlendedEffect>, eye: Readonly<{ x: number; z: number }>, masks: readonly [number, number],
    sun?: [number, number, number] | null, perspective = true, level?: Readonly<QualitySettingValues>): void {
    const sky = effects.get('skyAtmosphere');
    if (!sky || !sky.enabled) return;
    sky.colors.delete('u_cloudPanoramaSun');
    sky.uniforms.set('u_cloudParallelRays', perspective ? 0 : 1);
    const params = skyParamsOf(sky);
    if (!perspective || params('u_bakedClouds') <= 0.5 || params('u_planetRadius') > 0 || emptyCloudView(sky.uniforms)
        || (params('u_followSun') > 0.5 && sun === undefined && Renderer.hasPrimarySun())) {
        // A realtime view may share the frame with a baking view. A frame without an owner is handled by bakedFrame.
        sky.uniforms.set('u_cloudPanoramaOn', 0);
        sky.textures.delete('u_cloudPanorama');
        return;
    }
    const b = ready();
    if (!b) {
        sky.uniforms.set('u_cloudPanoramaOn', 0);
        sky.textures.delete('u_cloudPanorama');
        return;
    }
    const anchor = cloudAnchorOf(eye, params);
    // The masks' content too: one written again under the same handle is baked again.
    const maskKey = `${masks[0]}@${textureRevision(masks[0])}:${params('u_cloudMaskTile')}:${masks[1]}@${textureRevision(masks[1])}:${params('u_cloudMask2Tile')}`;
    let geometryKey = cloudGeometryKey(params);
    for (const { key, high } of CLOUD_QUALITY) geometryKey += `|${level?.[key] ?? high}`;
    const weather = { coverage: skyCloudCoverage(sky.uniforms), overcast: skyCloudOvercast(sky.uniforms) };
    const clockRevision = skyClockRevision();
    const direction = skySunOf(params, sun === undefined ? lightSun : sun);
    // A panorama can contain up to a full sweep of different views. Compare with
    // the inputs each strip was drawn for, since small frame-to-frame changes add up.
    const stale = maskKey !== b.maskKey || geometryKey !== b.geometryKey || clockRevision !== b.clockRevision
        || b.samples.some(sample => {
            const sunDot = direction[0] * sample.sun[0] + direction[1] * sample.sun[1] + direction[2] * sample.sun[2];
            return cloudAnchorCut(sample.anchor, anchor) || cloudWeatherCut(sample.weather, weather) || sunDot < CLOUD_SUN_HISTORY_COSINE;
        });
    const ownsUpdate = bakedFrame !== frame;
    if (ownsUpdate) {
        // The current view marches until all old strips have been replaced.
        if (stale || bakedFrame !== frame - 1) {
            b.whole = false;
            b.next = 0;
            b.samples.length = 0;
        }
        b.maskKey = maskKey;
        b.geometryKey = geometryKey;
        b.clockRevision = clockRevision;
        bakedFrame = frame;
        bakeStrip(b, sky, masks, { anchor, weather, sun: [...direction] }, level);
    }
    // A strip asked for this frame is drawn before the next one's scene: the panorama is whole the frame after its last strip.
    const whole = !b.failed && b.whole && (ownsUpdate || !stale);
    sky.textures.set('u_cloudPanorama', runtimeTextureRef('cloudPanorama', b.texture));
    sky.uniforms.set('u_cloudPanoramaOn', whole ? 1 : 0);
    if (whole) {
        const previous = (b.next + CLOUD_PANORAMA_STRIPS - 1) % CLOUD_PANORAMA_STRIPS;
        const [x, y, z] = b.samples[previous]!.sun;
        sky.colors.set('u_cloudPanoramaSun', { r: x, g: y, b: z, a: 0 });
    }
}

/** Lets the panorama go: a device lost, an app shut down, a test. */
export function resetCloudBake(): void {
    baker.release();
    bakedFrame = -1;
}
