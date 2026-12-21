// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { applySkyStill } from './skyStill';
import { isCustomSky, isCustomSkyOverlay } from './customSky';
import type { BuiltinTexture, EffectCategory, EffectDef, EffectSubPass } from './effects';
import { defineSystem, GetWorld } from '../ecs/system';
import type { World } from '../ecs/world';
import type { App } from '../app/app';
import { EditorView, editorViewClipNear, editorViewEye } from '../camera/EditorView';
import { OrthographicViewSpans, RenderViewpoint } from '../camera/RenderViewpoint';
import { Quality } from '../render/qualityRuntime';
import { renderWorldPosition } from '../render/renderWorldPosition';
import { EDITOR_VIEW_ENTITY } from '../camera/uiLayoutRect';
import { defineResource, Res } from '../ecs/resource';
import { Query } from '../ecs/query';
import type { Entity, Vec3 } from '../types';
import { PostProcessVolume, Transform, Camera, ProjectionType, ClearFlags, type PostProcessVolumeData, type TransformData, type CameraData } from '../ecs/component';
import { PostProcess, deviceHasCompute, type PostProcessAPI } from './PostProcessAPI';
import { getEffectDef, passAlternate, uniformInUnits } from './effects';
import type { QualitySettingValues } from '../render/qualitySettings/index';
import { blendVolumeEffects, computeVolumeFactor, fillWorldUnitDefaults, type ActiveVolume, type BlendedEffect, type VolumeTransform } from './volumeBlending';
import type { ShaderHandle } from '../render/material';
import { Material } from '../render/material';
import { applyWeatherToEffects, currentWeather, currentWeatherDrive, WeatherDrive } from './weather';
import { applyCloudsToFog } from './cloudShafts';
import { CLOUD_MASKS, CLOUD_MIN_COVERAGE, cloudAnchorCut, cloudAnchorOf, cloudWeatherCut, cloudGeometryKey, emptyCloudCoverage, skyCloudCoverage, skyCloudOvercast, type CloudAnchor, type CloudCoverage, type CloudWeather } from './cloudShadowParams';
import { setSkyClockWind, skyClockRevision, writeSkyClock } from './skyClock';
import { applyCloudBake } from './cloudBake';
import { applyPlanetSky, applySkySunHorizon, planetSkyFrame, skyParamsOf } from './skyEnvironment';
import { applyRainSheltersToRain } from '../render/rainShelter';
import { applyWetGroundToEffects, hasWetGround } from './wetGroundState';
import { applyFogOfWarToFog } from '../render/fogOfWar';
import { runtimeTextureHandle, runtimeTextureRef } from './runtimeTextures';
import { anchorUnderwaterPlane, applyUnderwaterToEffects, underwaterAt, type UnderwaterState } from './underwater';
import { applyTimeToEffects, currentTimeOfDay, currentTimeDrive, timeLightsApplied, TimeDrive } from './timeOfDay';

export interface PostProcessVolumeConfig {
    enabled: boolean;
}

export const PostProcessVolumeConfigResource = defineResource<PostProcessVolumeConfig>(
    { enabled: true },
    'PostProcessVolumeConfig'
);

interface VolumeTextureResources {
    resolve(ref: string): number;
    create(pixels: BuiltinTexture): number;
}

const volumeTextureResources = new WeakMap<PostProcessAPI, VolumeTextureResources>();

export function setVolumeTextureResources(api: PostProcessAPI, resources: VolumeTextureResources): void {
    volumeTextureResources.set(api, resources);
}

/** The texture a volume's texture param names, or 0 where it names none or it is not loaded. */
export function resolveVolumeTexture(api: PostProcessAPI | undefined, ref: string | undefined): number {
    if (!ref) return 0;
    return runtimeTextureHandle(ref) ?? (api ? volumeTextureResources.get(api)?.resolve(ref) ?? 0 : 0);
}

// Resolve each enabled reference once per view. A texture may arrive or be replaced
// while the authored reference and all effect settings stay the same.
function resolveEffectTextures(api: PostProcessAPI, effects: ResolvedEffects): Map<string, number> | undefined {
    let textures: Map<string, number> | undefined;
    for (const data of effects.values()) {
        if (!data.enabled) continue;
        for (const ref of data.textures.values()) {
            textures ??= new Map();
            if (!textures.has(ref)) textures.set(ref, resolveVolumeTexture(api, ref));
        }
    }
    return textures;
}

function getOrCreateShader(api: PostProcessAPI, key: string, factory: () => ShaderHandle): ShaderHandle {
    const existing = api.volumeShaders.get(key);
    if (existing !== undefined) return existing;

    const shader = factory();
    api.volumeShaders.set(key, shader);
    return shader;
}

function applyTextures(
    stack: ReturnType<PostProcessAPI['createStack']>,
    passName: string,
    textures: Map<string, string>,
    resolved: ReadonlyMap<string, number> | undefined,
): void {
    for (const [uniformName, ref] of textures) {
        const handle = resolved?.get(ref);
        if (handle) stack.setTexture(passName, uniformName, handle);
    }
}

/** The textures an effect brings itself, made once per App and per maker from the pixels its source group installed: effects that name one maker share its texture. */
const builtinTextureCache = new WeakMap<PostProcessAPI, Map<() => BuiltinTexture, number>>();

function builtinTexture(api: PostProcessAPI, make: () => BuiltinTexture): number {
    const resources = volumeTextureResources.get(api);
    if (!resources) return 0;
    let cache = builtinTextureCache.get(api);
    if (!cache) builtinTextureCache.set(api, cache = new Map());
    let handle = cache.get(make);
    if (handle === undefined) {
        handle = resources.create(make());
        if (handle) cache.set(make, handle);
    }
    return handle;
}

function applyBuiltinTextures(api: PostProcessAPI, stack: ReturnType<PostProcessAPI['createStack']>, passName: string,
                              def: NonNullable<ReturnType<typeof getEffectDef>>, named: Map<string, string>): void {
    if (!def.builtinTextures) return;
    for (const [name, make] of Object.entries(def.builtinTextures)) {
        if (named.has(name)) continue;
        const handle = builtinTexture(api, make);
        if (handle) stack.setTexture(passName, name, handle);
    }
}

// Resolve the sky's samplers before choosing a panorama. Both the live pass
// and the bake then use the same handles, including volume overrides.
function resolveSkyTextures(api: PostProcessAPI | undefined, type: string, sky: BlendedEffect): boolean {
    const builtins = getEffectDef(type)?.builtinTextures;
    if (!builtins) return true;
    for (const [name, make] of Object.entries(builtins)) {
        const ref = sky.textures.get(name);
        const handle = ref ? resolveVolumeTexture(api, ref) : api ? builtinTexture(api, make) : 0;
        if (!handle) return false;
        sky.textures.set(name, runtimeTextureRef(name, handle));
    }
    return true;
}

export type ResolvedEffects = Map<string, BlendedEffect>;

/** What the output stages among the effects ask of the last pass: the display look's table (a texture handle) and amount. */
function displayLutOf(effects: ResolvedEffects, resolved: ReadonlyMap<string, number> | undefined): { texture: number; amount: number } {
    for (const [type, data] of effects) {
        if (!data.enabled || getEffectDef(type)?.stage !== 'output' || type !== 'displayLut') continue;
        const ref = data.textures.get('u_lut');
        const texture = ref ? resolved?.get(ref) ?? 0 : 0;
        const amount = data.uniforms.get('u_intensity') ?? getEffectDef(type)?.uniforms.find((u) => u.name === 'u_intensity')?.defaultValue ?? 1;
        return { texture, amount };
    }
    return { texture: 0, amount: 0 };
}

function applyColors(
    stack: ReturnType<PostProcessAPI['createStack']>,
    passName: string,
    colors: BlendedEffect['colors'],
): void {
    for (const [uniformName, c] of colors) {
        stack.setUniformVec4(passName, uniformName, { x: c.r, y: c.g, z: c.b, w: c.a });
    }
}

// Per-stack signature of the last-applied effect set, so an unchanged frame can
// skip the whole wasm-boundary rebuild. Keyed by the stack object (auto-cleared
// when the stack is destroyed/GC'd).
const lastEffectSig = new WeakMap<object, string>();
// And of its SHAPE alone — which effects, which parameters, which textures — so a frame that only moved numbers
// (a weather in transition, a fading volume) writes them into the passes it has instead of building them again.
const lastShapeSig = new WeakMap<object, string>();
type CloudTangentFrame = NonNullable<ReturnType<typeof planetSkyFrame>>;
interface AtmosphereInputs extends CloudWeather {
    key: string;
    anchor?: CloudAnchor;
    tangent?: CloudTangentFrame;
}
const lastAtmosphereInputs = new WeakMap<object, Map<string, AtmosphereInputs>>();
const lastFroxelSampling = new WeakMap<object, string>();

// These values change the integral that fog feedback holds. Colour and light intensity are applied afterwards.
const FOG_MEDIUM_UNIFORMS = [
    'u_density', 'u_heightFalloff', 'u_baseHeight', 'u_fogBaseHeightLow', 'u_planetRadius', 'u_planetX', 'u_planetY', 'u_planetZ',
    'u_fogPlanetRadiusLow', 'u_fogPlanetXLow', 'u_fogPlanetYLow', 'u_fogPlanetZLow',
    'u_startDistance', 'u_volumeRange', 'u_skyFogDistance',
] as const;

const CLOUD_TANGENT_MIN_COSINE = Math.cos(5 * Math.PI / 180);

function cloudTangentCut(before: CloudTangentFrame | undefined, after: CloudTangentFrame | undefined): boolean {
    if (!before || !after) return before !== after;
    // Compare two basis directions to catch tilts and rotations around the local up, including at the opposite pole.
    const cosine = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
    return cosine(before.up, after.up) < CLOUD_TANGENT_MIN_COSINE
        || cosine(before.toLocal(1, 0, 0), after.toLocal(1, 0, 0)) < CLOUD_TANGENT_MIN_COSINE
        || cosine(before.toLocal(0, 0, 1), after.toLocal(0, 0, 1)) < CLOUD_TANGENT_MIN_COSINE;
}

function rejectStaleAtmosphereHistory(stack: object, effects: ResolvedEffects, eye?: Vec3): void {
    const previous = lastAtmosphereInputs.get(stack);
    const inputs = previous ?? new Map<string, AtmosphereInputs>();
    const sky = effects.get('skyAtmosphere');
    const skyParams = sky?.enabled ? skyParamsOf(sky) : undefined;
    const cloudKey = skyParams ? `${cloudGeometryKey(skyParams)}|${skyClockRevision()}` : '';
    const skyAnchor = eye && skyParams ? cloudAnchorOf(eye, skyParams) : undefined;
    const skyTangent = eye && skyParams ? planetSkyFrame({ eye, params: skyParams }) ?? undefined : undefined;
    const overcast = sky?.enabled ? skyCloudOvercast(sky.uniforms) : 0;
    for (const type of ['skyAtmosphere', 'heightFog']) {
        const effect = effects.get(type);
        if (!effect?.enabled) {
            inputs.delete(type);
            continue;
        }
        let key = CLOUD_MASKS.map(([texture, tile]) =>
            `${effect.textures.get(texture) ?? ''}:${effect.uniforms.get(tile) ?? 0}`).join('|');
        const coverage: CloudCoverage = type === 'heightFog'
            ? [Math.fround(effect.uniforms.get('u_skyCover') ?? 0), Math.fround(effect.uniforms.get('u_cloud2Coverage') ?? 0)]
            : skyCloudCoverage(effect.uniforms);
        const hasClouds = coverage.some(value => value > CLOUD_MIN_COVERAGE);
        if (type === 'heightFog') {
            // Compare the values the renderer receives, at its float precision.
            for (const uniform of FOG_MEDIUM_UNIFORMS) {
                const value = effect.uniforms.get(uniform);
                key += `|${value === undefined ? '' : Math.fround(value)}`;
            }
            // The fog integrates the resolved sky's cloud field through applyCloudsToFog.
            if (hasClouds) {
                key += `|${cloudKey}`;
            }
        } else {
            // A cloud pass that just stopped reading its panorama needs a fresh realtime integral.
            key += `|${cloudKey}|${effect.uniforms.get('u_cloudPanoramaOn') ?? 0}`;
        }
        const last = inputs.get(type);
        const anchor = type === 'skyAtmosphere' ? skyAnchor : undefined;
        // The sky and the cloud shadows in height fog integrate light in this tangent frame.
        const tangent = hasClouds ? skyTangent : undefined;
        const current = { key, coverage, overcast, anchor, tangent };
        const reset = last !== undefined && (last.key !== key || cloudWeatherCut(last, current)
            || cloudTangentCut(last.tangent, tangent)
            || (last.anchor !== undefined && anchor !== undefined && cloudAnchorCut(last.anchor, anchor)));
        effect.uniforms.set('u_atmosphereHistoryReset', reset ? 1 : 0);
        inputs.set(type, current);
    }
    if (!previous) lastAtmosphereInputs.set(stack, inputs);
}

function rejectStaleFroxelHistory(stack: object, effect: BlendedEffect | undefined, slices: number): void {
    if (!effect?.enabled) {
        lastFroxelSampling.delete(stack);
        return;
    }
    // The feedback stores incoming light at these cells and with this scattering phase.
    // Density and intensity are applied during integration, after feedback.
    const sampling = [slices, ...['u_slices', 'u_near', 'u_far', 'u_anisotropy'].map(name => {
        const value = effect.uniforms.get(name);
        return value === undefined ? '' : Math.fround(value);
    })].join('|');
    const previous = lastFroxelSampling.get(stack);
    effect.uniforms.set('u_froxelHistoryReset', previous !== undefined && previous !== sampling ? 1 : 0);
    lastFroxelSampling.set(stack, sampling);
}

/** How many frames in a row have to be whole before a view's exposure is the eye's, and how long it is waited for at most, in milliseconds. */
const OPENING_WHOLE_FRAMES = 3;
const OPENING_MOST_MS = 10_000;
/** The views whose picture is still being put together: since when, and how many whole frames there have been in a row. Gone once it is whole. */
const openingExposure = new WeakMap<object, { since: number; whole: number }>();
const openedExposure = new WeakSet<object>();

/**
 * A view's first frames are drawn while its shaders compile and before its sky lights it. Metered then, the exposure was that of a dark scene, and
 * was let down from there over seconds: a game opened washed out. Until the picture is whole the exposure is the one metered, frame by frame.
 */
function openExposure(api: PostProcessAPI, stack: object, effect: BlendedEffect | undefined): void {
    if (!effect?.enabled) return;
    if (!openedExposure.has(stack)) {
        let opening = openingExposure.get(stack);
        if (!opening) openingExposure.set(stack, opening = { since: performance.now(), whole: 0 });
        opening.whole = api._pictureIncomplete() ? 0 : opening.whole + 1;
        if (opening.whole > OPENING_WHOLE_FRAMES || performance.now() - opening.since > OPENING_MOST_MS) {
            openingExposure.delete(stack);
            openedExposure.add(stack);
        }
    }
    effect.uniforms.set('u_exposureOpening', openedExposure.has(stack) ? 0 : 1);
}

function textureSignature(textures: ReadonlyMap<string, string>, resolved: ReadonlyMap<string, number> | undefined): string {
    let sig = '';
    for (const [name, ref] of textures) sig += name + '=' + ref + '@' + (resolved?.get(ref) ?? 0) + ';';
    return sig;
}

function shapeSignature(effects: ResolvedEffects, resolved: ReadonlyMap<string, number> | undefined, level: Readonly<QualitySettingValues>): string {
    let sig = '';
    for (const [type, data] of effects) {
        if (!data.enabled) continue;
        sig += type + ':' + (data.shader ?? 0) + ':';
        for (const k of data.uniforms.keys()) sig += k + ',';
        sig += '|';
        sig += textureSignature(data.textures, resolved);
        sig += '|';
        for (const k of data.colors.keys()) sig += k + ',';
        // Pass presence and shader choice are both part of the stack's shape.
        for (const pass of getEffectDef(type)?.multiPass ?? []) {
            if (pass.when && !pass.when(data.uniforms)) sig += '0';
            else sig += passAlternate(pass, data.uniforms, level)?.key ?? '1';
        }
        sig += '#';
    }
    return sig;
}

function writePassFloats(
    stack: ReturnType<PostProcessAPI['createStack']>, name: string,
    values: ReadonlyMap<string, number>, fixed?: Readonly<Record<string, number>>,
): void {
    for (const [uniform, value] of values) {
        if (!fixed || !Object.prototype.hasOwnProperty.call(fixed, uniform)) stack.setUniform(name, uniform, value);
    }
    for (const [uniform, value] of Object.entries(fixed ?? {})) stack.setUniform(name, uniform, value);
}

function fragmentFallback(def: EffectDef): EffectSubPass[] | undefined {
    if (def.multiPass || !def.fallback || !(def.native || def.compute) || deviceHasCompute()) return undefined;
    return def.fallback;
}

function writeFallbackFloats(
    stack: ReturnType<PostProcessAPI['createStack']>, pass: EffectSubPass, def: EffectDef, values: ReadonlyMap<string, number>,
): void {
    for (const u of def.uniforms) {
        stack.setUniform(pass.name, u.name, pass.uniforms?.[u.name] ?? values.get(u.name) ?? uniformInUnits(u).defaultValue);
    }
    for (const [name, value] of Object.entries(pass.uniforms ?? {})) stack.setUniform(pass.name, name, value);
}

function writeValues(stack: ReturnType<PostProcessAPI['createStack']>, effects: ResolvedEffects): void {
    for (const [effectType, effectData] of effects) {
        const def = getEffectDef(effectType);
        if (!effectData.enabled || !def || def.stage) continue;
        const fallback = fragmentFallback(def);
        if (fallback) {
            for (const pass of fallback) writeFallbackFloats(stack, pass, def, effectData.uniforms);
            continue;
        }
        for (const pass of def.multiPass ?? [{ name: effectType, uniforms: undefined, when: undefined }]) {
            if (pass.when && !pass.when(effectData.uniforms)) continue;
            writePassFloats(stack, pass.name, effectData.uniforms, pass.uniforms);
            applyColors(stack, pass.name, effectData.colors);
        }
    }
}

/** Stable string of the enabled effects (type + uniforms + textures). */
function effectsSignature(effects: ResolvedEffects, resolved: ReadonlyMap<string, number> | undefined, level: Readonly<QualitySettingValues>): string {
    let sig = '';
    for (const [type, data] of effects) {
        if (!data.enabled) continue;
        sig += type + ':' + (data.shader ?? 0) + ':';
        for (const [k, v] of data.uniforms) sig += k + '=' + v + ';';
        // The shader a pass draws with can follow the quality level alone (createHeightFog's edgeless variant).
        for (const pass of getEffectDef(type)?.multiPass ?? []) sig += passAlternate(pass, data.uniforms, level)?.key ?? '';
        sig += '|';
        sig += textureSignature(data.textures, resolved);
        sig += '|';
        for (const [k, c] of data.colors) sig += k + '=' + c.r + ',' + c.g + ',' + c.b + ',' + c.a + ';';
        sig += '#';
    }
    return sig;
}

/**
 * The effects with the temporal anti-aliasing pass in them, where the quality level asks for it and the scene has not listed it: before the exposure
 * and the grading, after the lighting and the fog, which is where the harness measured it and where an author puts it. A level that does not ask
 * leaves the effects as they are, and so does an orthographic camera: jittered, sprites and text go soft, and a 2D game would pay a full-screen chain
 * for it. An author who lists `taa` on one still gets it.
 */
export function withTemporalAntialiasing(api: PostProcessAPI, effects: ResolvedEffects, perspective: boolean): ResolvedEffects {
    if (!perspective || api.antialiasing !== 'temporal' || effects.has('taa') || effects.has('tsr')) return effects;
    // A level that may draw the picture smaller than it shows it makes it whole again with the same pass; at full size that is TAA.
    const upscales = api.drawsBelowOutputSize;
    const taa: BlendedEffect = { enabled: true, uniforms: new Map([['u_blend', 0.1], ['u_objectMotion', 1]]), textures: new Map(), colors: new Map() };
    const type = upscales ? 'tsr' : 'taa';
    const out: ResolvedEffects = new Map();
    let placed = false;
    for (const [other, data] of effects) {
        if (!placed && AFTER_TEMPORAL.has(getEffectDef(other)?.category as EffectCategory)) {
            out.set(type, taa);
            placed = true;
        }
        out.set(other, data);
    }
    if (!placed) out.set(type, taa);
    return out;
}

const AFTER_TEMPORAL: ReadonlySet<EffectCategory> = new Set(['lens', 'color', 'stylize']);

/**
 * The effects with the dynamic GI set to its cheaper way, where the quality level in force asks for it (see `QualityProfile.dynamicGIReduced`).
 *
 * It is done to the effects and not to the stack as it is built: the stack is built once and a level is put in force after it, and what is
 * written here is part of what tells a stack its effects changed. It only ever makes the volume's own numbers cheaper.
 */
export function withReducedDynamicGI(api: PostProcessAPI, effects: ResolvedEffects): ResolvedEffects {
    const gi = effects.get('dynamicGI');
    if (!gi || !gi.enabled || !api.dynamicGIReduced) return effects;
    const uniforms = new Map(gi.uniforms);
    uniforms.set('u_halfRes', 1);
    uniforms.set('u_probeStride', Math.max(uniforms.get('u_probeStride') ?? 2, 4));
    uniforms.set('u_cardSlices', Math.max(uniforms.get('u_cardSlices') ?? 4, 8));
    uniforms.set('u_probeDensity', Math.min(uniforms.get('u_probeDensity') ?? 1, 2 / 3));
    const out: ResolvedEffects = new Map(effects);
    out.set('dynamicGI', { ...gi, uniforms });
    return out;
}

/**
 * The effects with a height fog that marches no light through its air, where the quality level in force leaves that out (`fogSunShafts`),
 * and that the scene's own shaders draw where they can (`u_sceneFog`, PostProcessPipeline::sceneHeightFog).
 */
export function withoutFogSunShafts(api: PostProcessAPI, effects: ResolvedEffects): ResolvedEffects {
    const fog = effects.get('heightFog');
    if (!fog || !fog.enabled || api.fogSunShafts) return effects;
    const uniforms = new Map(fog.uniforms);
    uniforms.set('u_volumetric', 0);
    uniforms.set('u_sceneFog', 1);
    const out: ResolvedEffects = new Map(effects);
    out.set('heightFog', { ...fog, uniforms });
    return out;
}

/**
 * Effects that work on light other than the sun's: ambient occlusion and the bounce, reflection and voxel GI. Contact
 * shadows take the sun's share out of a pixel, judged against the picture as the lit pass left it; after one of these the
 * picture is already scaled (an occluded crease by its ambient occlusion), the sun's light there is more than is left of the
 * pixel and the whole of it goes dark. So contact shadows run ahead of the first of them, wherever a volume listed them.
 */
const AFTER_CONTACT_SHADOWS: ReadonlySet<string> = new Set(['ssao', 'gtao', 'ssgi', 'ssr', 'voxelGI', 'dynamicGI']);

export function withContactShadowsFirst(effects: ResolvedEffects): ResolvedEffects {
    const contact = effects.get('contactShadows');
    if (!contact) return effects;
    const keys = [...effects.keys()];
    const first = keys.findIndex((k) => AFTER_CONTACT_SHADOWS.has(k));
    if (first < 0 || first > keys.indexOf('contactShadows')) return effects;
    const out: ResolvedEffects = new Map();
    for (const [k, v] of effects) {
        if (k === 'contactShadows') continue;
        if (k === keys[first]) out.set('contactShadows', contact);
        out.set(k, v);
    }
    return out;
}

/** Let a camera's volume stack go, when it has one. */
function releaseStack(api: PostProcessAPI, camera: Entity): void {
    const existing = api.volumeStacks.get(camera);
    if (!existing) return;
    // destroy() detaches this stack wherever it is still bound. The camera may already use a custom stack.
    existing.destroy();
    api.volumeStacks.delete(camera);
}

/** Distance fog shades surfaces before a sky fills their uncovered samples. */
function withDistanceFogBeforeSky(effects: ResolvedEffects): ResolvedEffects {
    const fog = effects.get('distanceFog');
    if (!fog?.enabled) return effects;
    const entries = [...effects];
    const sky = entries.findIndex(([type, effect]) => effect.enabled && (isCustomSky(type)
        || (type === 'skyAtmosphere' && (effect.uniforms.get('u_panorama') ?? 0) <= 0.001)));
    if (sky < 0) return effects;

    const authored = entries.findIndex(([type]) => type === 'distanceFog');
    const uniforms = new Map(fog.uniforms);
    uniforms.set('u_fogCoverage', 1);
    entries.splice(authored, 1);
    entries.splice(Math.min(authored, sky), 0, ['distanceFog', { ...fog, uniforms }]);
    return new Map(entries);
}

/** Surface occlusion shades geometry before the sky fills its uncovered samples. Volume fog reads both layers. */
function withVolumeFogAfterSky(effects: ResolvedEffects): ResolvedEffects {
    if (!effects.get('heightFog')?.enabled && !effects.get('froxelFog')?.enabled && !effects.get('underwater')?.enabled) return effects;
    const entries = [...effects];
    const underwater = entries.find(([type, effect]) => type === 'underwater' && effect.enabled);
    const isFog = ([type, effect]: [string, BlendedEffect]): boolean =>
        effect.enabled && (type === 'heightFog' || type === 'froxelFog');
    const atmosphericFog = entries.filter(isFog);
    const chain = entries.filter(entry => entry !== underwater && !isFog(entry));
    const isOcclusion = (type: string): boolean => type === 'gtao' || type === 'ssao';
    let sky = -1;
    let underlay = -1;
    let skyUnderlay = -1;
    for (const [i, [type, effect]] of chain.entries()) {
        if (!effect.enabled) continue;
        if (isCustomSkyOverlay(type) || (type === 'starfield' && sky >= 0)) {
            sky = i;
            skyUnderlay = underlay;
        } else if (type === 'skyAtmosphere' || isCustomSky(type)) {
            sky = underlay = skyUnderlay = i;
        } else if (!isOcclusion(type)) {
            underlay = -1;
        }
    }
    if (sky < 0) return effects;

    const after = chain.slice(sky + 1);
    const movedOcclusion = new Set<string>();
    if (skyUnderlay >= 0) {
        const [type, effect] = chain[skyUnderlay]!;
        if (type !== 'skyAtmosphere' || (effect.uniforms.get('u_panorama') ?? 0) <= 0.001) {
            for (let i = skyUnderlay + 1; i < chain.length; i++) {
                const [name, item] = chain[i]!;
                if (!item.enabled) continue;
                if (isOcclusion(name)) movedOcclusion.add(name);
                else if (i > sky) break;
            }
        }
    }
    // Keep the depth-dependent fog together while the sky and geometry are
    // still separate. Underwater attenuates the light after its path through air.
    const start = skyUnderlay >= 0 ? skyUnderlay : sky;
    return new Map([
        ...chain.slice(0, start),
        ...chain.filter(([type]) => movedOcclusion.has(type)),
        ...chain.slice(start, sky + 1).filter(([type]) => !movedOcclusion.has(type)),
        ...atmosphericFog,
        ...(underwater ? [underwater] : []),
        ...after.filter(([type]) => !movedOcclusion.has(type)),
    ]);
}

function applyBlendedEffects(
    api: PostProcessAPI,
    camera: Entity,
    blended: ResolvedEffects,
    perspective: boolean,
    eye?: Vec3,
): void {
    // Both views read the wetness owned by their own post-process pipeline.
    applyWetGroundToEffects(api, blended);
    const ordered = withContactShadowsFirst(withoutFogSunShafts(api, withReducedDynamicGI(api, withTemporalAntialiasing(api, blended, perspective))));
    const effects = withVolumeFogAfterSky(withDistanceFogBeforeSky(ordered));
    anchorUnderwaterPlane(effects.get('underwater'), eye);
    if (effects.size === 0) {
        releaseStack(api, camera);
        return;
    }

    let stack = api.volumeStacks.get(camera);
    if (!stack) {
        stack = api.createStack();
        api.volumeStacks.set(camera, stack);
    }
    rejectStaleAtmosphereHistory(stack, effects, eye);
    rejectStaleFroxelHistory(stack, effects.get('froxelFog'), api.levelValues.froxelFogSlices);

    openExposure(api, stack, effects.get('autoExposure'));

    // The rebuild below re-uploads the whole pass list + uniforms across the wasm
    // boundary; skip it when the resolved effect set is identical to last frame
    // (a static scene, or a fixed-weight global volume, never changes it).
    const textures = resolveEffectTextures(api, effects);
    const sig = effectsSignature(effects, textures, api.levelValues);
    if (lastEffectSig.get(stack) === sig) return;
    lastEffectSig.set(stack, sig);

    const look = displayLutOf(effects, textures);

    // The same effects with other numbers: write the numbers.
    const shape = shapeSignature(effects, textures, api.levelValues);
    if (lastShapeSig.get(stack) === shape) {
        writeValues(stack, effects);
        stack.setDisplayLut(look.texture, look.amount);
        updateVolumeStackBinding(api, camera, stack);
        return;
    }
    lastShapeSig.set(stack, shape);

    stack.clearPasses();

    for (const [effectType, effectData] of effects) {
        if (!effectData.enabled) continue;

        const def = getEffectDef(effectType);
        if (!def) continue;
        // A stage of the last pass is no pass: it is read off the effects once, below.
        if (def.stage) continue;

        const fallback = fragmentFallback(def);
        if (def.multiPass) {
            let continuesEffect = false;
            for (const subPass of def.multiPass) {
                if (subPass.when && !subPass.when(effectData.uniforms)) continue;
                const alt = passAlternate(subPass, effectData.uniforms, api.levelValues);
                const shader = alt ? getOrCreateShader(api, alt.key, alt.factory) : getOrCreateShader(api, subPass.name, subPass.factory);
                stack.addPass(subPass.name, shader, subPass.scale ?? 1, continuesEffect, subPass.minScale);
                if (def.finish && subPass === def.multiPass[def.multiPass.length - 1]) stack.setEffect(subPass.name, effectType);
                continuesEffect = true;
                writePassFloats(stack, subPass.name, effectData.uniforms, subPass.uniforms);
                applyTextures(stack, subPass.name, effectData.textures, textures);
                applyBuiltinTextures(api, stack, subPass.name, def, effectData.textures);
                applyColors(stack, subPass.name, effectData.colors);
            }
        } else if (fallback) {
            // No compute stage: the fragment version of the same effect stands in for it.
            for (const [index, subPass] of fallback.entries()) {
                const shader = getOrCreateShader(api, subPass.name, subPass.factory);
                stack.addPass(subPass.name, shader, subPass.scale ?? 1, index > 0, subPass.minScale);
                if (def.inline && fallback.length === 1) stack.setEffect(subPass.name, effectType);
                writeFallbackFloats(stack, subPass, def, effectData.uniforms);
            }
        } else if (def.native) {
            stack.addNativePass(effectType, def.native);
            for (const u of def.uniforms) stack.setUniform(effectType, u.name, effectData.uniforms.get(u.name) ?? uniformInUnits(u).defaultValue);
        } else if (def.compute) {
            // The params block is the effect's uniforms in their listed order, each at the volume's value or the effect's own default.
            stack.addComputePass(effectType, {
                source: def.compute.source,
                params: def.uniforms.map((u) => u.name),
                workgroupSize: def.compute.workgroupSize ?? [8, 8],
            });
            if (def.inline || def.finish) stack.setEffect(effectType, effectType);
            for (const u of def.uniforms) stack.setUniform(effectType, u.name, effectData.uniforms.get(u.name) ?? uniformInUnits(u).defaultValue);
        } else if (def.factory) {
            const shader = effectData.shader || getOrCreateShader(api, effectType, def.factory);
            stack.addPass(effectType, shader);
            if (def.inline || def.finish) stack.setEffect(effectType, effectType);
            for (const [uniformName, uniformValue] of effectData.uniforms) {
                stack.setUniform(effectType, uniformName, uniformValue);
            }
            applyTextures(stack, effectType, effectData.textures, textures);
            applyBuiltinTextures(api, stack, effectType, def, effectData.textures);
            applyColors(stack, effectType, effectData.colors);
        }
    }

    stack.setDisplayLut(look.texture, look.amount);
    updateVolumeStackBinding(api, camera, stack);
}

function updateVolumeStackBinding(api: PostProcessAPI, camera: Entity, stack: ReturnType<PostProcessAPI['createStack']>): void {
    // A stack with only a display look has no pass, and is still the camera's.
    if (stack.enabledPassCount > 0 || stack.displayLut.amount > 0) {
        if (api.getStack(camera) !== stack) api.bind(camera, stack);
    } else if (api.getStack(camera) === stack) {
        api.unbind(camera);
    }
}

/** The effects the scene's volumes resolve to for an eye at (x, y, z): blended, then moved by the weather, the time of day, the clouds and the water. */
export function effectsAt(volumes: { data: PostProcessVolumeData; tx: VolumeTransform }[], x: number, y: number, z: number,
    sun?: [number, number, number] | null, drivesCloudClock = false, dryingGround = false,
    underwater: UnderwaterState | null = null, perspective = true, api?: PostProcessAPI): ResolvedEffects {
    const activeVolumes: ActiveVolume[] = [];
    for (const { data, tx } of volumes) {
        const factor = computeVolumeFactor(data, tx, x, y, z);
        if (factor > 0) activeVolumes.push({ data, factor });
    }
    const blended = activeVolumes.length > 0 ? blendVolumeEffects(activeVolumes) : new Map() as ResolvedEffects;
    // The weather, if a Weather component is in the scene: scales and tints what the volumes resolved, and brings the effects a weather implies.
    const weather = currentWeather();
    const weatherDrive = currentWeatherDrive();
    if (weather) applyWeatherToEffects(blended, weather, weatherDrive, dryingGround);
    const clock = currentTimeOfDay();
    const clockDrive = currentTimeDrive();
    const clockLightsApplied = !!clock && timeLightsApplied();
    const previewFogUsesClockSun = !!clock && applyTimeToEffects(blended, clock, clockDrive, clockLightsApplied);
    const sky = blended.get('skyAtmosphere');
    if (drivesCloudClock) setSkyClockWind(sky, weather && (weatherDrive & WeatherDrive.Wind) ? weather.wind : 1);
    writeSkyClock(sky);
    const masks: [number, number] = [0, 0];
    if (sky?.enabled) {
        // The atmosphere starts at its ground sphere. Resolve the height once
        // for the visible sky, lighting, cloud shadows and the fog horizon.
        if ((sky.uniforms.get('u_altitude') ?? 0) < 0) sky.uniforms.set('u_altitude', 0);
        for (const [index, [name, tile]] of CLOUD_MASKS.entries()) {
            const handle = resolveVolumeTexture(api, sky.textures.get(name));
            masks[index] = handle;
            // Only sample a mask that is available. Give the live pass and the bake the same resolved texture.
            if (handle) sky.textures.set(name, runtimeTextureRef(name, handle));
            else {
                sky.textures.delete(name);
                if ((sky.uniforms.get(tile) ?? 0) > 0) sky.uniforms.set(tile, 0);
            }
        }
    }
    // On a planet the sky is that planet's, seen from the eye's height over it: before the clouds are baked from it.
    applyPlanetSky(blended, { x, y, z });
    applyCloudBake(blended, { x, z }, masks, sun, perspective, api?.levelValues);
    applySkyStill(blended, sun, (type, effect) => resolveSkyTextures(api, type, effect));
    applyCloudsToFog(blended);
    // A 2D rain is told where the ground under a roof is dry, by a mask drawn this frame.
    applyRainSheltersToRain(blended);
    applyFogOfWarToFog(blended);
    // A camera under water: the effect the water module says it needs.
    applyUnderwaterToEffects(blended, underwater);
    // The weather and the water add effects the blend never saw.
    fillWorldUnitDefaults(blended);
    const clockDrivesSky = (clockDrive & TimeDrive.Sky) !== 0;
    applySkySunHorizon(blended, { x, y, z }, clockLightsApplied && clockDrivesSky, previewFogUsesClockSun && clockDrivesSky);
    if (sky) {
        const values = sky.uniforms;
        // Keep the same pass parameters as the sky passes through clear weather and back into clouds.
        values.set('u_castCloudShadows', emptyCloudCoverage(values) ? 0 : (values.get('u_castCloudShadows') ?? 1));
    }
    return blended;
}

/** A sky that lights the scene: Sky Atmosphere, or one a project defined (customSky.ts), and what the volumes resolved for it. */
export interface LightingSky {
    type: string;
    effect: BlendedEffect;
    eye: { x: number; y: number; z: number };
    camera: Entity;
}

/** The 3D rain a view resolved this frame and where the view is: what the falling drops are drawn from (rainDrops.ts). */
export interface ViewRain { effect: BlendedEffect; eye: { x: number; y: number; z: number }; windDirection: number }

/** The sky a view resolved this frame, where it asks to light the scene, and its rain: the game's camera and the editor's eye each. */
interface ResolvedSkies {
    game: LightingSky | null;
    editor: LightingSky | null;
    gameRain: ViewRain | null;
    editorRain: ViewRain | null;
    hasGameView: boolean;
}
const resolvedSkies = new WeakMap<PostProcessAPI, ResolvedSkies>();

function skiesOf(api: PostProcessAPI): ResolvedSkies {
    let s = resolvedSkies.get(api);
    if (!s) {
        s = { game: null, editor: null, gameRain: null, editorRain: null, hasGameView: false };
        resolvedSkies.set(api, s);
    }
    return s;
}

const lightingSky = (effects: ResolvedEffects, eye: LightingSky['eye'], camera: Entity): LightingSky | null => {
    for (const [type, effect] of effects) {
        if (type !== 'skyAtmosphere' && !isCustomSky(type)) continue;
        if (effect.enabled && (effect.uniforms.get('u_lightScene') ?? 0) > 0.5) return { type, effect, eye: { x: eye.x, y: eye.y, z: eye.z }, camera };
    }
    return null;
};

/**
 * The Sky Atmosphere that lights the scene this frame, as resolved for the view being drawn: the editor's eye while it looks,
 * else the main game camera's. Null when that view's sky does not ask to light the scene (or there is none).
 */
export function resolvedLightingSky(api: PostProcessAPI, editorLooking: boolean): LightingSky | null {
    const s = skiesOf(api);
    return editorLooking ? s.editor : s.game;
}

/** The 3D rain resolved for the editor's eye or the main game camera, null where none falls. */
export function resolvedRain(api: PostProcessAPI, editorLooking: boolean): ViewRain | null {
    const s = skiesOf(api);
    return editorLooking ? s.editorRain : s.gameRain;
}

const rainOf = (effects: ResolvedEffects, eye: { x: number; y: number; z: number }): ViewRain | null => {
    const effect = effects.get('rain');
    // The wind the clouds go with, where the sky says one: the rain leans the same way.
    const sky = effects.get('skyAtmosphere');
    const windDirection = sky?.enabled ? (sky.uniforms.get('u_windDirection') ?? 60) : 0;
    return effect && effect.enabled ? { effect, eye: { x: eye.x, y: eye.y, z: eye.z }, windDirection } : null;
};

type VolumeSource = Iterable<[Entity, PostProcessVolumeData, TransformData]>;

function collectVolumes(world: World, query: VolumeSource): { data: PostProcessVolumeData; tx: VolumeTransform }[] {
    const volumes: { data: PostProcessVolumeData; tx: VolumeTransform }[] = [];
    for (const [entity, data, transform] of query) {
        const { x, y, z } = renderWorldPosition(world, entity, transform);
        volumes.push({ data, tx: { x, y, z } });
    }
    return volumes;
}

// system-access: the World composes the volumes' and cameras' transforms before they are read, and answers whether each camera's eye
// is under the water the scene's water registered with it, which no query names.
export const postProcessVolumeSystem = defineSystem(
    [Res(PostProcess), Query(PostProcessVolume, Transform), Query(Camera, Transform), GetWorld(), Res(RenderViewpoint), Res(OrthographicViewSpans), Res(Quality)],
    (
        api: PostProcessAPI,
        volumeQuery: VolumeSource,
        cameraQuery: Iterable<[Entity, CameraData, TransformData]>,
        world: World,
        viewpoint,
        orthographicSpans,
        quality,
    ) => {
        // PostUpdate resolves the cameras before RenderPipeline.beginFrame sets the filter.
        if (quality) api.setQualityFilter(quality.enabled ? quality.profile : null);
        // Scene updates may have moved a volume or its parent since the previous draw.
        world?.ensureTransformsComposed();
        const volumes = collectVolumes(world, volumeQuery);

        // Recomputed per camera: a local volume's weight depends on the camera position.
        const skies = skiesOf(api);
        skies.game = null;
        skies.gameRain = null;
        skies.hasGameView = false;
        // The driving sky must resolve before secondary views read the shared cloud clock.
        const cameras = [...cameraQuery];
        if (viewpoint?.camera !== undefined) {
            const mainIndex = cameras.findIndex(([entity]) => entity === viewpoint.camera);
            if (mainIndex > 0) cameras.unshift(cameras.splice(mainIndex, 1)[0]!);
        }
        for (const [cameraEntity, cameraData, cameraTransform] of cameras) {
            if (!cameraData.isActive) continue;
            // A camera that keeps the colour under it (a first-person view model's, any overlay) draws over another camera's
            // finished image. A stack of its own would run fog, sky and the look over that whole image again, with this camera's
            // cleared depth reading as "infinitely far": the world under a held gun went to fog and sky.
            if (cameraData.clearFlags === ClearFlags.Depth || cameraData.clearFlags === ClearFlags.Nothing) {
                releaseStack(api, cameraEntity);
                continue;
            }
            // Where the camera IS: a camera under a player has a local position near zero.
            const p = renderWorldPosition(world, cameraEntity, cameraTransform);
            const perspective = cameraData.projectionType !== ProjectionType.Orthographic;
            const submerged = perspective ? underwaterAt(world, p, cameraData.nearPlane)
                : underwaterAt(world, p, 0, orthographicSpans?.get(cameraEntity) ?? 0);
            const effects = effectsAt(volumes, p.x, p.y, p.z, api._renderedSunOf(cameraEntity), !skies.hasGameView, hasWetGround(api), submerged, perspective, api);
            if (!skies.hasGameView) {
                // The main scene camera supplies the environment and the wind of the shared cloud field.
                skies.game = lightingSky(effects, p, cameraEntity);
                skies.gameRain = rainOf(effects, p);
                skies.hasGameView = true;
            }
            applyBlendedEffects(api, cameraEntity, effects, perspective, p);
        }
        if (!skies.hasGameView) setSkyClockWind(undefined, 1);
    },
    { name: 'PostProcessVolumeSystem', runWhenPaused: true }
);

/**
 * The same for the editor's own eye, which is not a camera entity: while the editor looks at the scene through it, the scene's volumes are resolved at the eye
 * and bound to it, so the sky, the haze and the look are in the viewport as they are in the game. When it stops looking (the game's camera is) its stack is let go.
 */
export function editorViewVolumeSystem(app: App) {
    return defineSystem(
        [Res(PostProcess), Query(PostProcessVolume, Transform), Res(OrthographicViewSpans)],
        (api: PostProcessAPI, volumeQuery: VolumeSource, orthographicSpans) => {
            const view = app.hasResource(EditorView) ? app.getResource(EditorView) : null;
            const eye = EDITOR_VIEW_ENTITY as Entity;
            if (!view || !view.active || !app.getResource(PostProcessVolumeConfigResource).enabled) {
                skiesOf(api).editor = null;
                skiesOf(api).editorRain = null;
                if (api.volumeStacks.has(eye)) applyBlendedEffects(api, eye, new Map() as ResolvedEffects, false);
                return;
            }
            app.world.ensureTransformsComposed();
            const volumes = collectVolumes(app.world, volumeQuery);
            const at = view.perspective ? editorViewEye(view) : { x: view.x, y: view.y, z: view.z };
            const skies = skiesOf(api);
            const submerged = view.perspective ? underwaterAt(app.world, at, editorViewClipNear(view))
                : underwaterAt(app.world, editorViewEye(view), 0, orthographicSpans?.get(eye) ?? 0);
            const effects = effectsAt(volumes, at.x, at.y, at.z, api._renderedSunOf(eye), !skies.hasGameView, hasWetGround(api), submerged, view.perspective, api);
            skies.editor = lightingSky(effects, at, eye);
            skies.editorRain = rainOf(effects, at);
            applyBlendedEffects(api, eye, effects, view.perspective, at);
        },
        { name: 'EditorViewVolumeSystem', runWhenPaused: true },
    );
}

export function cleanupVolumeSystem(api: PostProcessAPI): void {
    for (const camera of api.volumeStacks.keys()) releaseStack(api, camera);

    for (const shader of api.volumeShaders.values()) {
        Material.releaseShader(shader);
    }
    api.volumeShaders.clear();
}
