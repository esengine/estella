// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { ShaderHandle } from '../render/material';
import { REFERENCE_UNITS_PER_METER, worldUnitScale } from '../ecs/worldUnits';
import { FOG_UNIFORMS, FOG_EXPLORED_TEXTURE, FOG_VISIBLE_TEXTURE } from './fogOfWarMask';
import { WET_MAP_TEXTURE, WET_MAP_UNIFORMS, WET_TIME_UNIFORMS } from './wetGroundState';
import { RAIN_SHELTER_UNIFORMS, RAIN_SHELTER_MASK_TEXTURE, RAIN_SHELTER_MASK_SIZE, RAIN_SHELTER_MASK_MIN, RAIN_SHELTER_MASK_MAX } from './rainShelterMask';
import { effectSourcesOf, computeSourceOf } from './effectSources';
import { CLOUD_DEFAULT_COVERAGE, CLOUD_EXTINCTION, CLOUD_UNITS_PER_KM, CLOUD_VERTICAL_DEFAULTS, emptyCloudView } from './cloudShadowParams';
import type { EffectStage, FinishPart } from './effectStage';
import type { QualitySettingGroup } from '../render/qualitySettings/types';
import type { QualitySettingValues } from '../render/qualitySettings/index';
import type { basicEffects } from './sources/basic';
import type { atmosphereEffects } from './sources/atmosphere';
import type { starfieldEffects } from './sources/starfield';
import type { lightingEffects } from './sources/lighting';
import type { agxEffects } from './sources/agx';
import type { lensEffects as LensEffects } from './lensEffects';
import type { gtaoPasses as GtaoPasses } from './gtao';
import type { subsurfacePasses as SubsurfacePasses } from './subsurface';
import type { localExposurePasses as LocalExposurePasses } from './localExposure';
import type { voxelGIFallback as VoxelGIFallback } from './voxelGIFallback';
import type { froxelFogPasses as FroxelFogPasses } from './froxelFog';
import { VOXEL_ATLAS } from './voxelAtlas';
import { AIR_COLOR_EARTH } from './airScatter';
import { SSR_DEPTH_LEVELS } from './ssrPyramid';
import { MIST_BANK_NOISE, PUDDLE_NOISE, SNOW_DRIFT_NOISE } from './surfaceNoise';

// The effect shaders are installed by group (see effectSources.ts). These read like the objects they stand for.
/** The factories of the built-in effects' shaders. Calling one needs the group that carries it installed. */
const froxelFogPasses = effectSourcesOf<typeof FroxelFogPasses>('froxelFog');
export const postProcessEffects = effectSourcesOf<typeof basicEffects & typeof atmosphereEffects & typeof starfieldEffects & typeof lightingEffects & typeof agxEffects>(
    'basic', 'atmosphere', 'starfield', 'lighting', 'agx',
);
const lensEffects = effectSourcesOf<typeof LensEffects>('lens');
const gtaoPasses = effectSourcesOf<typeof GtaoPasses>('gtao');
const subsurfacePasses = effectSourcesOf<typeof SubsurfacePasses>('subsurface');
/** The blue-noise mask, by one maker for every effect that reads it: a texture is made once per maker. */
const BLUE_NOISE = (): BuiltinTexture => gtaoPasses.blueNoise();
const localExposurePasses = effectSourcesOf<typeof LocalExposurePasses>('localExposure');
const voxelGIFallback = effectSourcesOf<typeof VoxelGIFallback>('voxelGI');

export interface EffectUniformDef {
    name: string;
    label: string;
    min: number;
    max: number;
    step: number;
    defaultValue: number;
    /**
     * The "effect does nothing" value a partial-weight volume blend fades toward.
     * 0 for additive/intensity params (default); 1 for MULTIPLICATIVE params
     * (contrast, saturation, zoom) — blending those from 0 crushes the image to
     * black / extreme distortion at a volume's soft edge.
     */
    neutralValue?: number;
    /**
     * A setting keeps its value in the first contributing volume, while a strength fades from neutral.
     * A heading is a setting that blends along the shortest arc in degrees.
     * These parameters use the declared default when the first volume leaves them unset.
     */
    volumeBlend?: 'setting' | 'strength' | 'heading';
    /** Supplied by the engine. The inspector does not author it. */
    internal?: boolean;
    /**
     * A world length (1) or a world rate per length (-1): its default is written at 100 units a metre and follows the
     * project's units per metre when a volume leaves it unset (ecs/worldUnits.ts). A value a volume states is never scaled.
     */
    worldUnits?: 1 | -1;
}

/**
 * A uniform as it reads in this project: a world-unit one's default and range scaled to the project's units per metre
 * (a length by the scale, a rate per length by its inverse), any other as declared. What the volume system fills an
 * unset uniform with, and what an inspector offers.
 */
/**
 * Whether a uniform is a CHOICE (a switch, a mode: a handful of whole values the effect reads by a threshold) rather than a
 * dial. A choice takes only its own values; a dial takes any number, and its `min`/`max` are where an inspector's slider runs,
 * not a wall: a fog's base height on a world whose plain is 400 m up is far outside a slider sized for a room, and still right.
 */
export function uniformIsChoice(u: Pick<EffectUniformDef, 'min' | 'max' | 'step'>): boolean {
    return u.step >= 1 && Number.isInteger(u.step) && (u.max - u.min) / u.step <= 16;
}

export function uniformInUnits(u: EffectUniformDef): EffectUniformDef {
    if (!u.worldUnits) return u;
    const s = worldUnitScale();
    if (s === 1) return u;
    const k = u.worldUnits === 1 ? s : 1 / s;
    const lo = u.min * k, hi = u.max * k;
    return { ...u, defaultValue: u.defaultValue * k, min: Math.min(lo, hi), max: Math.max(lo, hi), step: u.step * k };
}

/** A texture parameter (LUT, mask): the sampler uniform it binds to. */
export interface EffectTextureDef {
    name: string;
    label: string;
    /** Set by the engine from another effect, not by a scene: an inspector does not list it. */
    internal?: boolean;
}

/** Pixels an effect brings itself, RGBA8. Clamped at the edges unless `wrap` says it tiles (a noise table read far past 0..1). */
export interface BuiltinTexture {
    width: number;
    height: number;
    pixels: Uint8Array;
    wrap?: 'clamp' | 'repeat';
}

/** A colour parameter (fog colour): the vec4 uniform it feeds and its default. */
export interface EffectColorDef {
    name: string;
    label: string;
    defaultValue: { r: number; g: number; b: number; a: number };
    /** Keep the first contributing volume's tint while the effect's strength fades. */
    volumeBlend?: 'setting';
}

export interface EffectSubPass {
    name: string;
    factory: () => ShaderHandle;
    /**
     * Fraction of the chain size this sub-pass draws at (default 1). The chain's
     * LAST pass always draws full size — it feeds the blit — so a fractional
     * effect ends on a pass that reads the small result and writes the big one.
     */
    scale?: number;
    minScale?: number;
    levelStep?: { key: string; atLeast: number; /** The steps are sizes, each half the one before: an effect drawn at a half runs one fewer. */ halves?: boolean };
    /**
     * Uniforms this pass always carries, whatever the volume says. An intermediate draw pass
     * without history can set `u_targetWidth` and `u_targetHeight` to size its target in texels.
     */
    uniforms?: Record<string, number>;
    /** @internal Whether this pass participates in the effect for the resolved volume. */
    when?: (uniforms: ReadonlyMap<string, number>) => boolean;
    /**
     * Other shaders the pass may draw with: the first whose `when` holds of the effect's values and the quality level in force (a flat height
     * fog, one without the march at edges) is used, the pass's own factory when none does. A change of choice builds the stack again, so
     * `when` should turn seldom; `key` names the shader in the cache.
     */
    alternates?: readonly PassAlternate[];
}

/** @internal One of a pass's other shaders (EffectPass.alternates). */
export interface PassAlternate {
    key: string;
    factory: () => ShaderHandle;
    when: (uniforms: ReadonlyMap<string, number>, level: Readonly<QualitySettingValues>) => boolean;
}

/** @internal The shader a pass draws with: the first alternate whose `when` holds, or null for the pass's own. */
export function passAlternate(pass: { alternates?: readonly PassAlternate[] }, uniforms: ReadonlyMap<string, number>,
                              level: Readonly<QualitySettingValues>): PassAlternate | null {
    for (const alt of pass.alternates ?? []) if (alt.when(uniforms, level)) return alt;
    return null;
}

/**
 * A compute-shader effect (WebGPU only). Group 0: 0 input, 1 output (rgba16float), 2 uniforms as f32s in order,
 * 3 size (w, h, 1/w, 1/h), 4 scene depth, 5 linear clamp sampler; entry `main`.
 */
export interface ComputeEffectSource {
    source: string;
    /** The workgroup size the shader declares; it is dispatched over the whole picture in groups of this. Default 8 x 8. */
    workgroupSize?: [number, number];
}

/** What an effect is for, which is how an editor groups a list of thirty: the camera, the colour, the light, the air, the edges, a look. */
export type EffectCategory = 'lens' | 'color' | 'light' | 'atmosphere' | 'aa' | 'stylize';

export interface EffectDef {
    type: string;
    label: string;
    /** Set for every built-in effect, by the table at the end of this file. */
    category?: EffectCategory;
    qualityGroup?: QualitySettingGroup;
    labelZh?: string;
    /**
     * Set for an effect that is a stage of the chain's last pass and not a pass of its own ("displayLut"): it has no shader, and the volume's
     * values are handed to the stack for the last pass to read, which runs once and after the output transform.
     */
    stage?: 'output';
    /** What compiles the effect's draw shader. Absent for a compute effect (see {@link compute}) and an output stage. */
    factory?: () => ShaderHandle;
    /** Set instead of `factory` for an effect that runs as a compute shader. */
    compute?: ComputeEffectSource;
    /** Set instead of `factory` for an effect the engine implements itself, in compute passes of its own ("voxelGI"). */
    native?: string;
    /**
     * Passes that stand in for a `native` or `compute` effect on a device that cannot run it (a fragment version of a compute
     * one). They take every one of the effect's uniforms, as a multi-pass effect's passes do.
     */
    fallback?: EffectSubPass[];
    uniforms: EffectUniformDef[];
    /** Texture params, carried on the volume as serialized refs (`textures`). */
    textures?: EffectTextureDef[];
    /**
     * Textures the effect brings itself, by sampler uniform: made once per App from the pixels a source group installed and bound unless
     * the volume names one. For data an effect is meaningless without (AgX's table), not for a choice an author makes.
     */
    builtinTextures?: Record<string, () => BuiltinTexture>;
    /** Colour params, carried on the volume as `colors`. */
    colors?: EffectColorDef[];
    multiPass?: EffectSubPass[];
    inline?: () => EffectStage;
    /** Its part in a pass that finishes the picture; of an effect of several passes, its last one's. */
    finish?: () => FinishPart;
}

const effectRegistry = new Map<string, EffectDef>();

let passOwners: Map<string, string> | null = null;

let registryRevision = 0;

export function registerEffect(def: EffectDef): void {
    effectRegistry.set(def.type, def);
    passOwners = null;
    registryRevision++;
}

/** Moves whenever an effect is registered: what was worked out from the registry before it moved is to be worked out again. */
export function effectRegistryRevision(): number {
    return registryRevision;
}

export function getEffectDef(type: string): EffectDef | undefined {
    return effectRegistry.get(type);
}

/**
 * The names of every pass an effect puts in the chain, in order: its sub-passes' for a multi-pass effect
 * (`ssao` is four, named `ssao_ao`, `ssao_blur_x` …; `autoExposure` is `ae_measure`, `ae_adapt`,
 * `ae_apply`), its own type otherwise. Empty for a type nobody registered. What a quality level that leaves an
 * effect out has to remove, and what no guess from the effect's name would find.
 */
export function effectPassNames(type: string): string[] {
    const wanted = type.toLowerCase();
    for (const def of effectRegistry.values()) {
        if (def.type.toLowerCase() !== wanted) continue;
        return def.multiPass ? def.multiPass.map((pass) => pass.name) : [def.type, ...(def.fallback?.map((pass) => pass.name) ?? [])];
    }
    return [];
}

export function effectOfPass(passName: string): string | undefined {
    if (!passOwners) {
        passOwners = new Map();
        for (const def of effectRegistry.values()) {
            for (const pass of effectPassNames(def.type)) passOwners.set(pass.toLowerCase(), def.type);
        }
    }
    return passOwners.get(passName.toLowerCase());
}

export function effectQualityGroup(type: string): QualitySettingGroup {
    return getEffectDef(type)?.qualityGroup ?? 'postProcessing';
}

export function getEffectTypes(): string[] {
    return Array.from(effectRegistry.keys());
}

export function getAllEffectDefs(): EffectDef[] {
    return Array.from(effectRegistry.values());
}

registerEffect({
    type: 'blur',
    label: 'Blur',
    factory: () => postProcessEffects.createBlur(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 20, step: 0.1, defaultValue: 2 },
    ],
});

registerEffect({
    type: 'froxelFog',
    label: 'Volumetric Fog (Local Lights)',
    qualityGroup: 'sky',
    multiPass: [
        { name: 'froxel_light', factory: () => froxelFogPasses.createLight(), scale: 0.75, minScale: 0.1875 },
        { name: 'froxel_resolve', factory: () => froxelFogPasses.createResolve(), scale: 0.75, minScale: 0.1875 },
        { name: 'froxel_sum_near', factory: () => froxelFogPasses.createSumNear(), scale: 0.75, minScale: 0.1875 },
        { name: 'froxel_sum_far', factory: () => froxelFogPasses.createSumFar(), scale: 0.75, minScale: 0.1875 },
        { name: 'froxel_apply', factory: () => froxelFogPasses.createApply() },
    ],
    uniforms: [
        { name: 'u_density', label: 'Density', min: 0, max: 0.02, step: 0.0001, defaultValue: 0.0015, neutralValue: 0, worldUnits: -1 },
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 16, step: 0.1, defaultValue: 1, neutralValue: 0 },
        { name: 'u_anisotropy', label: 'Anisotropy', min: -0.9, max: 0.9, step: 0.05, defaultValue: 0.4 },
        { name: 'u_near', label: 'Near', min: 1, max: 100000, step: 1, defaultValue: 100, worldUnits: 1 },
        { name: 'u_far', label: 'Far', min: 10, max: 1000000, step: 10, defaultValue: 3000, worldUnits: 1 },
        { name: 'u_blend', label: 'Temporal Blend', min: 0.02, max: 1, step: 0.01, defaultValue: 0.1 },
    ],
});

const BLOOM_INTENSITY_DEFAULT = 1.5;
const bloomHasStrength = (u: ReadonlyMap<string, number>): boolean =>
    (u.get('u_intensity') ?? BLOOM_INTENSITY_DEFAULT) !== 0;

registerEffect({
    type: 'bloom',
    label: 'Bloom',
    factory: () => postProcessEffects.createBloomExtract(),
    finish: () => postProcessEffects.bloomFinish(),
    uniforms: [
        // Threshold reaches past 1: under the linear pipeline's HDR intermediates
        // only over-range energy (bright lights) blooms, leaving LDR art crisp.
        { name: 'u_threshold', label: 'Threshold', min: 0, max: 2, step: 0.01, defaultValue: 0.4, volumeBlend: 'setting' },
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 5, step: 0.1, defaultValue: BLOOM_INTENSITY_DEFAULT, volumeBlend: 'strength' },
        { name: 'u_radius', label: 'Radius', min: 0.5, max: 5, step: 0.1, defaultValue: 1, volumeBlend: 'setting' },
    ],
    // A pyramid, not a blur at full size: the over-range light at half size, five steps down to 1/64, five back up, each
    // adding the step of its own size back. The glow reaches far and falls off softly, near light stays tight, and almost
    // all of the work is done on small targets (about a third of the five full-size blurs it replaces).
    multiPass: [
        { name: 'bloom_prefilter', factory: () => postProcessEffects.createBloomPrefilter(), scale: 0.5,
            alternates: [{ key: 'bloom_prefilter_quick', factory: () => postProcessEffects.createBloomPrefilter(true), when: (_u: ReadonlyMap<string, number>, level: Readonly<QualitySettingValues>) => level.postOnePass }] },
        { name: 'bloom_down_1', factory: () => postProcessEffects.createBloomDown(1), scale: 0.25, levelStep: { key: 'bloomLevels', halves: true, atLeast: 1 } },
        { name: 'bloom_down_2', factory: () => postProcessEffects.createBloomDown(2), scale: 0.125, levelStep: { key: 'bloomLevels', halves: true, atLeast: 2 } },
        { name: 'bloom_down_3', factory: () => postProcessEffects.createBloomDown(3), scale: 0.0625, levelStep: { key: 'bloomLevels', halves: true, atLeast: 3 } },
        { name: 'bloom_down_4', factory: () => postProcessEffects.createBloomDown(4), scale: 0.03125, levelStep: { key: 'bloomLevels', halves: true, atLeast: 4 } },
        { name: 'bloom_down_5', factory: () => postProcessEffects.createBloomDown(5), scale: 0.015625, levelStep: { key: 'bloomLevels', halves: true, atLeast: 5 } },
        { name: 'bloom_up_4', factory: () => postProcessEffects.createBloomUp(4, 'bloom_down_4'), scale: 0.03125, levelStep: { key: 'bloomLevels', halves: true, atLeast: 5 } },
        { name: 'bloom_up_3', factory: () => postProcessEffects.createBloomUp(3, 'bloom_down_3'), scale: 0.0625, levelStep: { key: 'bloomLevels', halves: true, atLeast: 4 } },
        { name: 'bloom_up_2', factory: () => postProcessEffects.createBloomUp(2, 'bloom_down_2'), scale: 0.125, levelStep: { key: 'bloomLevels', halves: true, atLeast: 3 } },
        { name: 'bloom_up_1', factory: () => postProcessEffects.createBloomUp(1, 'bloom_down_1'), scale: 0.25, levelStep: { key: 'bloomLevels', halves: true, atLeast: 2 } },
        { name: 'bloom_up_0', factory: () => postProcessEffects.createBloomUp(0, 'bloom_prefilter'), scale: 0.5, levelStep: { key: 'bloomLevels', halves: true, atLeast: 1 } },
        { name: 'bloom_composite', factory: () => postProcessEffects.createBloomComposite() },
    // The pyramid follows the level's bloomResolution down to a quarter of its own size; the composite stays the picture's.
    ].map(pass => ({ ...pass, when: bloomHasStrength, ...(pass.scale ? { minScale: pass.scale / 4 } : {}) })),
});

registerEffect({
    type: 'vignette',
    label: 'Vignette',
    factory: () => postProcessEffects.createVignette(),
    inline: () => postProcessEffects.vignetteStage(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 0.6 },
        { name: 'u_softness', label: 'Softness', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
        { name: 'u_radius', label: 'Radius', min: 0.05, max: 2, step: 0.01, defaultValue: 1 },
        { name: 'u_roundness', label: 'Roundness', min: 0, max: 1, step: 0.01, defaultValue: 0 },
    ],
});

registerEffect({
    type: 'grayscale',
    label: 'Grayscale',
    factory: () => postProcessEffects.createGrayscale(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
});

registerEffect({
    type: 'colorGrade',
    label: 'Color Grade',
    factory: () => postProcessEffects.createColorGrade(),
    inline: () => postProcessEffects.colorGradeStage(),
    uniforms: [
        { name: 'u_exposure', label: 'Exposure', min: -3, max: 3, step: 0.05, defaultValue: 0 },
        { name: 'u_contrast', label: 'Contrast', min: 0, max: 2, step: 0.01, defaultValue: 1, neutralValue: 1 },
        { name: 'u_saturation', label: 'Saturation', min: 0, max: 2, step: 0.01, defaultValue: 1, neutralValue: 1 },
        { name: 'u_temperature', label: 'Temperature', min: -1, max: 1, step: 0.01, defaultValue: 0 },
        { name: 'u_tint', label: 'Tint', min: -1, max: 1, step: 0.01, defaultValue: 0 },
        // Split toning and the black level act on the picture as the display shows it, so they belong AFTER Tonemap; before it, 0 to 1
        // is only part of the scene's light and the tints would act on that part.
        { name: 'u_toneLow', label: 'Tone Low', min: 0, max: 1, step: 0.01, defaultValue: 0.03 },
        { name: 'u_toneHigh', label: 'Tone High', min: 0, max: 1, step: 0.01, defaultValue: 0.55 },
        { name: 'u_curve', label: 'S-Curve', min: 0, max: 1, step: 0.01, defaultValue: 0, neutralValue: 0 },
        // A grade's slope and offset, on the picture as the display shows it: every tone times the gain, then the offset added.
        { name: 'u_gain', label: 'Gain', min: 0, max: 4, step: 0.01, defaultValue: 1, neutralValue: 1 },
        { name: 'u_offset', label: 'Offset', min: -0.5, max: 0.5, step: 0.001, defaultValue: 0, neutralValue: 0 },
    ],
    colors: [
        // Multipliers, not colour-managed: white leaves a tone as it is, teal in the shadows and warm in the highlights is the cinema look.
        { name: 'u_shadowTint', label: 'Shadow Tint', defaultValue: { r: 1, g: 1, b: 1, a: 1 } },
        { name: 'u_highlightTint', label: 'Highlight Tint', defaultValue: { r: 1, g: 1, b: 1, a: 1 } },
        // Added to every tone, a tenth of the colour: lifted blacks that carry a hue.
        { name: 'u_lift', label: 'Lift', defaultValue: { r: 0, g: 0, b: 0, a: 1 } },
    ],
});

registerEffect({
    type: 'highlightCompression',
    label: 'Highlight Compression',
    factory: () => postProcessEffects.createHighlightCompression(),
    inline: () => postProcessEffects.highlightCompressionStage(),
    uniforms: [
        { name: 'u_intensity', label: 'Strength', min: 0, max: 4, step: 0.05, defaultValue: 0.6, neutralValue: 0, volumeBlend: 'strength' },
        { name: 'u_threshold', label: 'Threshold', min: 0, max: 8, step: 0.05, defaultValue: 0.8, volumeBlend: 'setting' },
        { name: 'u_reinhard', label: 'Reinhard Mix', min: 0, max: 1, step: 0.01, defaultValue: 0, volumeBlend: 'setting' },
    ],
});

registerEffect({
    type: 'chromaticAberration',
    label: 'Chromatic Aberration',
    factory: () => postProcessEffects.createChromaticAberration(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 20, step: 0.1, defaultValue: 3 },
    ],
});

registerEffect({
    type: 'tonemap',
    label: 'Tonemap (ACES)',
    factory: () => postProcessEffects.createTonemap(),
    uniforms: [
        { name: 'u_exposure', label: 'Exposure', min: -3, max: 3, step: 0.05, defaultValue: 0 },
        { name: 'u_curve', label: 'Fitted ACES', min: 0, max: 1, step: 1, defaultValue: 0, neutralValue: 0 },
    ],
});

registerEffect({
    type: 'fxaa',
    label: 'FXAA',
    factory: () => postProcessEffects.createFxaa(),
    finish: () => postProcessEffects.fxaaFinish(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
});

registerEffect({
    type: 'lensDistortion',
    label: 'Lens Distortion',
    factory: () => postProcessEffects.createLensDistortion(),
    uniforms: [
        { name: 'u_strength', label: 'Strength', min: -1, max: 1, step: 0.01, defaultValue: 0 },
        { name: 'u_zoom', label: 'Zoom', min: 0.5, max: 2, step: 0.01, defaultValue: 1, neutralValue: 1 },
    ],
});

registerEffect({
    type: 'pixelate',
    label: 'Pixelate',
    factory: () => postProcessEffects.createPixelate(),
    uniforms: [
        { name: 'u_pixelSize', label: 'Pixel Size', min: 1, max: 64, step: 1, defaultValue: 4 },
    ],
});

registerEffect({
    type: 'outline',
    label: 'Outline',
    factory: () => postProcessEffects.createOutline(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 1 },
        { name: 'u_threshold', label: 'Threshold', min: 0, max: 1, step: 0.01, defaultValue: 0.2 },
        { name: 'u_thickness', label: 'Thickness', min: 0.5, max: 4, step: 0.5, defaultValue: 1 },
    ],
});

registerEffect({
    type: 'depthOutline',
    label: 'Depth Outline',
    factory: () => postProcessEffects.createDepthOutline(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 1 },
        { name: 'u_threshold', label: 'Threshold', min: 0.0005, max: 0.2, step: 0.0005, defaultValue: 0.01 },
        { name: 'u_thickness', label: 'Thickness', min: 1, max: 4, step: 1, defaultValue: 1 },
    ],
});

registerEffect({
    type: 'edgeOutline',
    label: 'Edge Outline',
    factory: () => postProcessEffects.createEdgeOutline(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 1 },
        // A silhouette: how far a neighbour is behind this pixel, as a share of its own depth.
        { name: 'u_depthThreshold', label: 'Depth Threshold', min: 0.0005, max: 0.2, step: 0.0005, defaultValue: 0.01 },
        // A crease: how far the two surfaces face apart (0 the same way, 1 at a right angle, 2 opposite).
        { name: 'u_normalThreshold', label: 'Crease Threshold', min: 0.02, max: 1.5, step: 0.01, defaultValue: 0.4 },
        { name: 'u_thickness', label: 'Thickness', min: 1, max: 4, step: 1, defaultValue: 1 },
    ],
    colors: [
        { name: 'u_lineColor', label: 'Line Colour', defaultValue: { r: 0, g: 0, b: 0, a: 1 } },
    ],
});

registerEffect({
    type: 'mist2d',
    label: 'Mist 2D',
    factory: () => postProcessEffects.createMist2d(),
    uniforms: [
        // How thick the mist is where it is thickest.
        { name: 'u_density', label: 'Density', min: 0, max: 1, step: 0.01, defaultValue: 0.55, volumeBlend: 'strength' },
        // How much of the ground it covers: 0 is none, 1 nearly all.
        { name: 'u_coverage', label: 'Coverage', min: 0, max: 1, step: 0.01, defaultValue: 0.6, volumeBlend: 'setting' },
        // WORLD lengths: the size of the banks, how fast they drift, and which way (degrees from +X).
        { name: 'u_scale', label: 'Scale', min: 40, max: 4000, step: 10, defaultValue: MIST_BANK_NOISE.defaultSize, volumeBlend: 'setting' },
        { name: 'u_speed', label: 'Speed', min: 0, max: 400, step: 1, defaultValue: 18, volumeBlend: 'setting' },
        { name: 'u_direction', label: 'Direction', min: 0, max: 360, step: 1, defaultValue: 25, volumeBlend: 'heading' },
        // How much of what is lit scatters in the mist: a lamp glows in it.
        { name: 'u_glow', label: 'Glow', min: 0, max: 2, step: 0.01, defaultValue: 0.6, volumeBlend: 'setting' },
    ],
    colors: [
        { name: 'u_fogColor', label: 'Colour', defaultValue: { r: 0.62, g: 0.72, b: 0.76, a: 1 } },
    ],
});

registerEffect({
    type: 'rain2d',
    label: 'Rain 2D',
    factory: () => postProcessEffects.createRain2d(),
    uniforms: [
        // How much rain falls: how many of the streaks a layer could hold are there.
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 2, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // How wet the ground is: how far it darkens and how clearly the rings read.
        { name: 'u_wetness', label: 'Wetness', min: 0, max: 1, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // How much of the ground is standing water, and how big the pools are (a WORLD length).
        { name: 'u_puddles', label: 'Puddles', min: 0, max: 1, step: 0.01, defaultValue: 0.4, neutralValue: 0 },
        { name: 'u_puddleScale', label: 'Puddle Size', min: 20, max: 4000, step: 10, defaultValue: 220 },
        // A WORLD length: the size of the grid cell each ring lives in.
        { name: 'u_rippleScale', label: 'Ripple Scale', min: 6, max: 400, step: 1, defaultValue: 36 },
        { name: 'u_wind', label: 'Wind', min: -1, max: 1, step: 0.01, defaultValue: 0.15 },
        { name: 'u_speed', label: 'Speed', min: 0.2, max: 6, step: 0.1, defaultValue: 1.6 },
        { name: 'u_streakLength', label: 'Streak Length', min: 0.05, max: 0.9, step: 0.01, defaultValue: 0.3 },
        // How many texels a side the shelter mask is: the picture of where the rain is dry is painted this big every frame, so a bigger mask has finer
        // edges and costs more, and a quality level can hold it lower.
        { name: 'u_maskSize', label: 'Shelter Mask Size', min: RAIN_SHELTER_MASK_MIN, max: RAIN_SHELTER_MASK_MAX, step: 64, defaultValue: RAIN_SHELTER_MASK_SIZE },
        // Where the mask sits in the world, written each frame by the rain-shelter system with the mask itself.
        ...RAIN_SHELTER_UNIFORMS,
    ],
    textures: [
        { name: RAIN_SHELTER_MASK_TEXTURE, label: 'Shelter Mask', internal: true },
    ],
    colors: [
        { name: 'u_streakColor', label: 'Streak Colour', defaultValue: { r: 0.78, g: 0.82, b: 0.9, a: 1 } },
    ],
});

registerEffect({
    type: 'fog2d',
    label: 'Fog of War 2D',
    factory: () => postProcessEffects.createFog2d(),
    uniforms: [
        // How bright ground that has been seen and left is, and how much of its colour goes.
        { name: 'u_forgetLight', label: 'Remembered Brightness', min: 0, max: 1, step: 0.01, defaultValue: 0.4 },
        { name: 'u_forgetDesat', label: 'Remembered Desaturation', min: 0, max: 1, step: 0.01, defaultValue: 0.7 },
        // Where the maps sit in the world, written each frame by the fog-of-war system with the maps themselves.
        ...FOG_UNIFORMS,
    ],
    textures: [
        { name: FOG_EXPLORED_TEXTURE, label: 'Explored Map', internal: true },
        { name: FOG_VISIBLE_TEXTURE, label: 'Visible Map', internal: true },
    ],
    colors: [
        { name: 'u_unexploredColor', label: 'Unexplored Colour', defaultValue: { r: 0, g: 0, b: 0, a: 1 } },
    ],
});

registerEffect({
    type: 'distanceFog',
    label: 'Distance Fog',
    factory: () => postProcessEffects.createDistanceFog(),
    uniforms: [
        { name: 'u_fogNear', label: 'Near', min: 0, max: 500, step: 0.5, defaultValue: 10, worldUnits: 1, volumeBlend: 'setting' },
        { name: 'u_fogFar', label: 'Far', min: 0, max: 500, step: 0.5, defaultValue: 60, worldUnits: 1, volumeBlend: 'setting' },
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 1, volumeBlend: 'strength' },
    ],
    // The default is the shader's own `#pragma param u_fogColor` default, so a
    // volume that never names the colour fogs exactly as it always did.
    colors: [
        { name: 'u_fogColor', label: 'Colour', defaultValue: { r: 0.6, g: 0.68, b: 0.78, a: 1 } },
    ],
});

registerEffect({
    type: 'starfield',
    label: 'Starfield',
    factory: () => postProcessEffects.createStarfield(),
    uniforms: [
        { name: 'u_intensity', label: 'Brightness', min: 0, max: 8, step: 0.01, defaultValue: 1 },
        { name: 'u_density', label: 'Density', min: 0, max: 3, step: 0.01, defaultValue: 1 },
        { name: 'u_size', label: 'Size (pixels)', min: 0.5, max: 4, step: 0.01, defaultValue: 1 },
        { name: 'u_band', label: 'Band', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
        { name: 'u_bandTilt', label: 'Band Tilt', min: -90, max: 90, step: 1, defaultValue: 25 },
        { name: 'u_bandTurn', label: 'Band Turn', min: 0, max: 360, step: 1, defaultValue: 0 },
        { name: 'u_sunSize', label: 'Sun Size (degrees)', min: 0, max: 10, step: 0.01, defaultValue: 0 },
        { name: 'u_sunGlow', label: 'Sun Glow', min: 0, max: 4, step: 0.01, defaultValue: 1 },
    ],
});

registerEffect({
    type: 'skyAtmosphere',
    label: 'Sky Atmosphere',
    factory: () => postProcessEffects.createSkyClouds(),
    // Clouds and their shadow are computed at half size and depth-aware upsampled; sky bodies stay full size. A
    // quarter size shows jitter grain.
    multiPass: [
        {
            name: 'sky_clouds', factory: () => postProcessEffects.createSkyClouds(), scale: 0.5,
            when: (u) => !emptyCloudView(u),
        },
        { name: 'sky_composite', factory: () => postProcessEffects.createSkyAtmosphere() },
    ],
    uniforms: [
        // On a planet the sky is of the ground the camera stands on: the radius, above 0, turns that on, and the centre is where the planet stands.
        { name: 'u_planetRadius', label: 'Planet Radius', min: 0, max: 100000000, step: 100, defaultValue: 0, neutralValue: 0 },
        { name: 'u_planetX', label: 'Planet Centre X', min: -100000000, max: 100000000, step: 100, defaultValue: 0 },
        { name: 'u_planetY', label: 'Planet Centre Y', min: -100000000, max: 100000000, step: 100, defaultValue: 0 },
        { name: 'u_planetZ', label: 'Planet Centre Z', min: -100000000, max: 100000000, step: 100, defaultValue: 0 },
        // How bright the sky is.
        { name: 'u_intensity', label: 'Brightness', min: 0, max: 8, step: 0.01, defaultValue: 1 },
        // The sky as the scene's environment: every Ambient light that names no environment of its own lights with this sky (its diffuse
        // light and its reflection), worked out again as the sky changes. Off, the sky is only seen (postprocess/skyEnvironment).
        { name: 'u_lightScene', label: 'Light the Scene', min: 0, max: 1, step: 1, defaultValue: 0, neutralValue: 0 },
        // How much of the sky behind the scene (a panorama, a clear colour) is kept: 0 replaces it, 1 leaves it.
        { name: 'u_panorama', label: 'Keep Background', min: 0, max: 1, step: 0.01, defaultValue: 0, neutralValue: 1 },
        // 0 is the weather's to say not at all; 1 a sky with no break in it. A Weather component drives it.
        { name: 'u_overcast', label: 'Overcast', min: 0, max: 1, step: 0.01, defaultValue: 0 },
        // How much of the sun and sky the ground gives back, when this sky lights the scene: the lower half of its light, so
        // a wall in shadow takes the sunlit ground's bounce as well as the sky's. Lighting only:
        // the sky drawn below the horizon is behind the ground anyway.
        { name: 'u_groundAlbedo', label: 'Ground Albedo', min: 0, max: 1, step: 0.01, defaultValue: 0.2 },
        // How much of that bounce a face turned from the sun loses: the ground before it is in its own shadow. 0 gives it all, and
        // a backlit rock is lit as much from below as from the sky, its faces alike; toward 1 its shaded side reads by the sky.
        { name: 'u_groundShade', label: 'Shaded Side Bounce Loss', min: 0, max: 1, step: 0.01, defaultValue: 0, neutralValue: 0 },
        // How much haze (Mie scattering) the air holds: more is a whiter, glarier sky and a redder sunset.
        { name: 'u_haze', label: 'Haze', min: 0, max: 8, step: 0.05, defaultValue: 1 },
        // The camera's height above the ground the sky is seen from, in kilometres.
        { name: 'u_altitude', label: 'Altitude', min: 0, max: 20, step: 0.1, defaultValue: CLOUD_VERTICAL_DEFAULTS.altitude },
        // A planet's ground radius, kilometres, set from its Planet Radius each view (applyPlanetSky); 0 is the Earth's.
        { name: 'u_skyGroundKm', label: 'Sky Ground Radius', min: 0, max: 100000000, step: 1, defaultValue: 0, internal: true },
        // How thick the air is against the Earth's: 1 is the Earth's sixty kilometres of it; a small planet wants a thin shell (its radius
        // over the Earth's, or some times that), which from its ground is the same sky.
        { name: 'u_airScale', label: 'Air Scale', min: 0.001, max: 1, step: 0.001, defaultValue: 1 },
        { name: 'u_sunSize', label: 'Sun Size', min: 0.2, max: 8, step: 0.1, defaultValue: 1 },
        { name: 'u_sunBrightness', label: 'Sun Brightness', min: 0, max: 400, step: 1, defaultValue: 40 },
        // The glow round the sun, which the air scatters just off it: 0 is the disc alone, 1 a hazy noon, 3 the blinding sun of a
        // thick alien air. It scales with Sun Size and Sun Brightness and reddens with the disc at the horizon.
        { name: 'u_sunGlow', label: 'Sun Glow', min: 0, max: 4, step: 0.01, defaultValue: 0, neutralValue: 0 },
        { name: 'u_moon', label: 'Moon', min: 0, max: 4, step: 0.05, defaultValue: 1 },
        { name: 'u_stars', label: 'Stars', min: 0, max: 4, step: 0.05, defaultValue: 1 },
        // How much of the sky the clouds cover, 0 to 1. A weather raises it.
        { name: 'u_clouds', label: 'Cloud Coverage', min: 0, max: 1, step: 0.01, defaultValue: CLOUD_DEFAULT_COVERAGE, neutralValue: 0 },
        // Where the cloud layer starts and how deep it is, in kilometres above the ground.
        { name: 'u_cloudBase', label: 'Cloud Base', min: 0.2, max: 10, step: 0.1, defaultValue: CLOUD_VERTICAL_DEFAULTS.base },
        { name: 'u_cloudThickness', label: 'Cloud Thickness', min: 0.2, max: 8, step: 0.1, defaultValue: CLOUD_VERTICAL_DEFAULTS.thickness },
        { name: 'u_cloudBrightness', label: 'Cloud Brightness', min: 0, max: 4, step: 0.05, defaultValue: 1 },
        // How fast the clouds drift (kilometres a second) and which way (degrees from +Z toward +X).
        { name: 'u_windSpeed', label: 'Wind Speed', min: 0, max: 2, step: 0.01, defaultValue: 0.05 },
        { name: 'u_windDirection', label: 'Wind Direction', min: 0, max: 360, step: 1, defaultValue: 60, volumeBlend: 'heading' },
        // 1: the sun is the scene's directional light. 0: the two angles are. A TimeOfDay component writes them.
        { name: 'u_followSun', label: 'Follow Scene Sun', min: 0, max: 1, step: 1, defaultValue: 1, volumeBlend: 'setting' },
        { name: 'u_sunAzimuth', label: 'Sun Azimuth', min: 0, max: 360, step: 1, defaultValue: 40, volumeBlend: 'heading' },
        { name: 'u_sunElevation', label: 'Sun Elevation', min: -90, max: 90, step: 1, defaultValue: 35, volumeBlend: 'setting' },
        // How much of the sun the clouds keep off the scene's surfaces. Above 0 the clouds are fixed to the world, not carried along with the camera.
        { name: 'u_cloudShadow', label: 'Cloud Shadows', min: 0, max: 1, step: 0.01, defaultValue: 0, neutralValue: 0 },
        // How far the cloud shadow map reaches each way from the camera, in km. Beyond it the sun is not dimmed; nearer, a texel is finer.
        // Set it a little past the camera's far plane: the map is 512 texels across, so 16 km is a 62 m texel.
        { name: 'u_cloudShadowExtentKm', label: 'Cloud Shadow Reach (km)', min: 1, max: 200, step: 0.5, defaultValue: 16 },
        // How many world units are a kilometre: the sky is in kilometres, the scene in its own units.
        { name: 'u_unitsPerKm', label: 'World Units per km', min: 100, max: 10000000, step: 100, defaultValue: CLOUD_UNITS_PER_KM, worldUnits: 1 },
        // With a Cloud Mask, how many kilometres of the cloud layer one repeat of it covers (0 leaves the clouds to the noise): the mask gives the clouds
        // their shape, the noise only erodes it. The second mask is a softer, higher layer folded in at a third.
        { name: 'u_cloudMaskTile', label: 'Cloud Mask Tile (km)', min: 0, max: 100, step: 0.1, defaultValue: 0 },
        { name: 'u_cloudMask2Tile', label: 'Cloud Mask 2 Tile (km)', min: 0, max: 100, step: 0.1, defaultValue: 0 },
        // The size of the clouds, 2 being half as wide, and how soft their edges are.
        { name: 'u_cloudScale', label: 'Cloud Scale', min: 0.1, max: 8, step: 0.05, defaultValue: 1 },
        { name: 'u_cloudSoftness', label: 'Cloud Softness', min: 0.02, max: 1, step: 0.01, defaultValue: 0.22 },
        // How fast the clouds' shapes change as they drift. 0 keeps each cloud as it is.
        { name: 'u_cloudChange', label: 'Cloud Change', min: 0, max: 1, step: 0.001, defaultValue: 0.004 },
        // How bright a cloud's edge is near the sun.
        { name: 'u_cloudSilver', label: 'Silver Lining', min: 0, max: 2, step: 0.01, defaultValue: 0.6 },
        // A second layer with a height, a grain and a wind of its own: high thin cloud over the main layer, or a low one under it. 0 costs nothing.
        { name: 'u_cloud2Coverage', label: 'Upper Layer Coverage', min: 0, max: 1, step: 0.01, defaultValue: 0, neutralValue: 0 },
        { name: 'u_cloud2Base', label: 'Upper Layer Base', min: 0.2, max: 20, step: 0.1, defaultValue: CLOUD_VERTICAL_DEFAULTS.upperBase },
        { name: 'u_cloud2Thickness', label: 'Upper Layer Thickness', min: 0.05, max: 8, step: 0.05, defaultValue: CLOUD_VERTICAL_DEFAULTS.upperThickness },
        { name: 'u_cloud2Scale', label: 'Upper Layer Scale', min: 0.1, max: 8, step: 0.05, defaultValue: 1.8 },
        // × the wind up there: it usually blows harder.
        { name: 'u_cloud2Wind', label: 'Upper Layer Wind', min: 0, max: 8, step: 0.05, defaultValue: 1.6 },
        // Where the clouds have got to, added up by the sky's clock (skyClock.ts).
        { name: 'u_cloudDriftX', label: 'Cloud Drift X', min: -1e8, max: 1e8, step: 0.01, defaultValue: 0, internal: true },
        { name: 'u_cloudDriftZ', label: 'Cloud Drift Z', min: -1e8, max: 1e8, step: 0.01, defaultValue: 0, internal: true },
        { name: 'u_cloud2DriftX', label: 'Upper Layer Drift X', min: -1e8, max: 1e8, step: 0.01, defaultValue: 0, internal: true },
        { name: 'u_cloud2DriftZ', label: 'Upper Layer Drift Z', min: -1e8, max: 1e8, step: 0.01, defaultValue: 0, internal: true },
        { name: 'u_cloudEvolve', label: 'Cloud Evolve', min: 0, max: 1e8, step: 0.01, defaultValue: 0, internal: true },
        // 1: the clouds are drawn into a panorama of the dome a sixteenth a frame and each sky pixel looks itself up in it, instead of every
        // pixel marching the layer, for a phone or a mini-game: the dome is new every sixteen frames (cloudBake.ts, which has the cost measured).
        { name: 'u_bakedClouds', label: 'Baked Clouds', min: 0, max: 1, step: 1, defaultValue: 0, neutralValue: 0 },
        // The marched clouds walk half the slab's steps each frame, from a place that moves frame to frame, and are averaged with what
        // the frames before walked in the same direction: the full walk for half its cost. Sky just uncovered by a moving edge walks
        // every step. Off, each frame walks every step on its own. Baked Clouds, when its panorama is whole, marches nothing here.
        { name: 'u_temporal', label: 'Reuse Previous Frames', min: 0, max: 1, step: 1, defaultValue: 1, neutralValue: 1 },
        // Set each frame by cloudBake.ts: 1 once the panorama has been filled.
        { name: 'u_cloudPanoramaOn', label: 'Cloud Panorama Ready', min: 0, max: 1, step: 1, defaultValue: 0, internal: true },
        // How much air there is to scatter the light (Rayleigh), times the Earth's: 0.3 is a thin sky that stays dark and sharp, as on a
        // high, cold world; 3 a thick one, deep in colour overhead and pale and long-lit at the horizon. Air Colour says which colour.
        { name: 'u_airDensity', label: 'Air Density', min: 0, max: 8, step: 0.01, defaultValue: 1 },
    ],
    colors: [
        // The colour the air scatters most (Rayleigh): the Earth's air scatters blue far more than red, so its sky is blue overhead and
        // its low sun red. Another world's air scatters other light: a green sky, a red sky with a blue sunset. Its channels are how
        // strongly each is scattered, blue being 1 on Earth; the sun is reddened by what the air takes from it, so sunsets follow.
        { name: 'u_airColor', label: 'Air Colour', defaultValue: { r: AIR_COLOR_EARTH[0], g: AIR_COLOR_EARTH[1], b: AIR_COLOR_EARTH[2], a: 1 } },
        // The colour of the dust and droplets in the air (Mie), which light the sky round the sun and make its glow. White passes the sun's
        // light on as it is, reddened on the Earth. Under an air of another colour that light is the air's opposite, and over the sky it goes
        // grey: a green air leaves the sun magenta. Gold dust turns it back to warm.
        { name: 'u_hazeColor', label: 'Haze Colour', defaultValue: { r: 1, g: 1, b: 1, a: 1 } },
        // The colour the ground gives the light back in, times Ground Albedo: what a shaded wall over a meadow or red sand is lit by from
        // below. Lighting only, as the albedo is. White gives back the light's own colour, and shade over a coloured ground reads grey.
        { name: 'u_groundColor', label: 'Ground Colour', defaultValue: { r: 1, g: 1, b: 1, a: 1 } },
    ],
    textures: [
        { name: 'u_cloudMask', label: 'Cloud Mask (tileable coverage, linear, repeat)' },
        { name: 'u_cloudMask2', label: 'Cloud Mask 2 (a softer, higher layer)' },
        { name: 'u_cloudPanorama', label: 'Baked Cloud Panorama', internal: true },
    ],
});

// Diffuse global illumination from a world-space voxel cache the frame seeds and the camera remembers: light a surface
// that has left the screen still gives is kept. Compute passes run on WebGPU; WebGL2 uses a fragment atlas.
registerEffect({
    type: 'voxelGI',
    label: 'Voxel GI',
    native: 'voxelGI',
    // WebGL2 gathers at half size by default. Render quality can lower it to quarter size.
    fallback: [
        { name: 'gi_voxels', factory: () => voxelGIFallback.createVoxels(), uniforms: { u_feedbackWidth: VOXEL_ATLAS.width, u_feedbackHeight: VOXEL_ATLAS.height } },
        { name: 'gi_gather', factory: () => voxelGIFallback.createGather(), scale: 0.5, minScale: 0.25 },
        { name: 'gi_apply', factory: () => voxelGIFallback.createApply() },
    ],
    uniforms: [
        // How much of the gathered light is added over the picture.
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 4, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // Rays per surface point: more is smoother and costs in proportion.
        { name: 'u_rays', label: 'Rays', min: 1, max: 32, step: 1, defaultValue: 8 },
        // The world size of a voxel: the cache is 128 x 64 x 128 of them around the camera, so this sets how far it reaches and how finely.
        { name: 'u_voxelSize', label: 'Voxel Size', min: 0.01, max: 400, step: 0.01, defaultValue: 40, worldUnits: 1 },
        // How far a ray looks, in voxels.
        { name: 'u_range', label: 'Range', min: 4, max: 90, step: 1, defaultValue: 48 },
        // Brighter than this a surface does not give out, so one lamp does not light the street from a single pixel.
        { name: 'u_maxBounce', label: 'Max Bounce', min: 0.5, max: 16, step: 0.5, defaultValue: 3 },
        // What the cache keeps each frame of what it held: lower forgets sooner (a moving light follows faster), higher is steadier.
        { name: 'u_decay', label: 'Memory', min: 0, max: 0.99, step: 0.01, defaultValue: 0.93 },
        // How far off its own voxel a ray starts, in voxels, so a surface is not lit by itself.
        { name: 'u_bias', label: 'Start Bias', min: 0, max: 4, step: 0.1, defaultValue: 1.2 },
        // The gather runs at 1 / this of the picture's size along each axis.
        { name: 'u_divisor', label: 'Resolution Divisor', min: 1, max: 4, step: 1, defaultValue: 2 },
        // How much of each frame's gather goes into the picture; lower is smoother and slower to follow a change.
        { name: 'u_blend', label: 'Temporal Blend', min: 0.02, max: 1, step: 0.01, defaultValue: 0.2 },
        // 1 shows the gathered light alone.
        { name: 'u_debug', label: 'Show GI Only', min: 0, max: 1, step: 1, defaultValue: 0 },
        // What the sun lights off screen is read from its shadow map, which holds no colour: such a surface is lit as one of this albedo.
        // 0 leaves the sun out, and the cache then knows only what the picture shows.
        { name: 'u_sunAlbedo', label: 'Off-screen Sun Albedo', min: 0, max: 1, step: 0.01, defaultValue: 0.6 },
        // How much of the light a surface was bounced gives off again, which is what carries light past the first bounce (into a
        // corner, onto a face only another lit face sees). 0 is one bounce.
        { name: 'u_bounceFeedback', label: 'Multi-bounce', min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
});

// Diffuse global illumination from the scene's distance field and surface cache (docs/GI_LUMEN_DESIGN.md): rays traced through the field,
// the light of the surfaces they meet read from cards the engine keeps lit, probes of 8 x 8 pixels interpolated to the picture. Compute passes the
// engine declares itself, so WebGPU only; the scene it traces is fed by sdk/src/gi/dynamicGISystem.ts. Leaves no light through a wall.
registerEffect({
    type: 'dynamicGI',
    label: 'Dynamic GI',
    native: 'dynamicGI',
    uniforms: [
        // How much of the gathered light is added over the picture.
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 4, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // How much of each frame replaces what the cards and probes held; lower is smoother and slower to follow a change.
        { name: 'u_blend', label: 'Temporal Blend', min: 0.02, max: 1, step: 0.01, defaultValue: 0.15 },
        // The cards (the surfaces the rays read light from) are relit a slice at a time over this many frames: their light changes slowly.
        { name: 'u_cardSlices', label: 'Card Update Frames', min: 1, max: 16, step: 1, defaultValue: 4 },
        // One in this many of a probe's 64 rays is traced each frame, alternating; the history fills the rest in.
        { name: 'u_probeStride', label: 'Probe Ray Stride', min: 1, max: 8, step: 1, defaultValue: 2 },
        // Measuring: skip the cards (1), the probes (2), the apply (4), declare nothing (8), or stop before the apply (16), to read what the rest costs.
        // Pixels between probes; 0 keeps about 160 x 90 of them whatever the size of the picture.
        { name: 'u_probeSpacing', label: 'Probe Spacing', min: 0, max: 64, step: 1, defaultValue: 0 },
        { name: 'u_skip', label: 'Skip Passes (profiling)', min: 0, max: 63, step: 1, defaultValue: 0 },
        // 1: one pixel in four asks the probes and the rest take the light of the four round them. A quality level below the highest turns it on.
        { name: 'u_halfRes', label: 'Half Resolution', min: 0, max: 1, step: 1, defaultValue: 0 },
        // How many of the rows of probes are kept where Probe Spacing is 0: fewer cost less and blur the light more.
        { name: 'u_probeDensity', label: 'Probe Density', min: 0.25, max: 1, step: 0.01, defaultValue: 1 },
        // Field Cell Size makes three levels, each four times the last, that follow the camera. 0 is one field over the whole scene where
        // that comes out no coarser than 10 cm cells, and 10 cm following the camera where it would (a scene over some 12 m across).
        { name: 'u_cellSize', label: 'Field Cell Size', min: 0, max: 1000, step: 0.1, defaultValue: 0, worldUnits: 1 },
    ],
});

// A compute effect on a device with a compute stage (WebGPU); a fragment pass of the same arithmetic stands in for it on one without (WebGL2).
registerEffect({
    type: 'sharpen',
    label: 'Sharpen',
    compute: { get source() { return computeSourceOf('sharpen'); } },
    fallback: [{ name: 'sharpen_fs', factory: () => postProcessEffects.createSharpen() }],
    inline: () => postProcessEffects.sharpenStage(),
    uniforms: [
        // How hard a pixel is pushed away from the mean of its neighbours. 0 leaves the picture alone.
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 2, step: 0.01, defaultValue: 0.5, neutralValue: 0 },
        // How far past the range of its neighbours a pixel may be pushed, as a share of that range: 0 cannot overshoot at all.
        { name: 'u_limit', label: 'Overshoot Limit', min: 0, max: 1, step: 0.01, defaultValue: 0.25 },
    ],
});

// No extinction or in-scattering in an empty medium. Even tiny positive densities can obscure a long ray.
const heightFogHasOpacity = (u: ReadonlyMap<string, number>): boolean =>
    (u.get('u_maxOpacity') ?? 1) > 0 && u.get('u_density') !== 0;
const heightFogIsFlat = (u: ReadonlyMap<string, number>): boolean => (u.get('u_planetRadius') ?? 0) <= 0;

/** The fallback length used by height fog where the depth buffer has no surface. */
export const HEIGHT_FOG_SKY_DISTANCE = 1000 * REFERENCE_UNITS_PER_METER;

registerEffect({
    type: 'heightFog',
    label: 'Height Fog',
    factory: () => postProcessEffects.createHeightFogVolume(),
    // The sun's light through the haze (the shadow map, the clouds' shafts) is the dear part and smooth: it is walked at half size and
    // read back by how near each texel's ray is to the pixel's. The haze itself is analytic and stays full size.
    multiPass: [
        {
            name: 'fog_volume', factory: () => postProcessEffects.createHeightFogVolume(), scale: 0.5, minScale: 0.125,
            // The composite only reads the volume when scene sunlight can contribute along the ray.
            when: (u) => heightFogHasOpacity(u) && (u.get('u_volumetric') ?? 0) > 0 && (u.get('u_followSun') ?? 1) > 0.5
                && (u.get('u_inscatter') ?? 0.6) !== 0
                && (u.get('u_volumeRange') ?? 3000) > (u.get('u_startDistance') ?? 0),
            alternates: [{ key: 'fog_volume_flat', factory: () => postProcessEffects.createHeightFogVolume(true), when: heightFogIsFlat }],
        },
        {
            name: 'fog_composite', factory: () => postProcessEffects.createHeightFog(), when: heightFogHasOpacity,
            // Without fogEdgeRays an edge takes the nearest volume ray and the march is left out of the program (createHeightFog);
            // without fogSkyEdges a pixel at a silhouette against the sky is fogged once, for the part that covers more of it.
            alternates: [
                { key: 'fog_composite_flat_edgeless_one_layer', factory: () => postProcessEffects.createHeightFog(true, false, false),
                  when: (u, level) => heightFogIsFlat(u) && !level.fogEdgeRays && !level.fogSkyEdges },
                { key: 'fog_composite_flat_edgeless', factory: () => postProcessEffects.createHeightFog(true, false),
                  when: (u, level) => heightFogIsFlat(u) && !level.fogEdgeRays },
                { key: 'fog_composite_flat', factory: () => postProcessEffects.createHeightFog(true), when: heightFogIsFlat },
                { key: 'fog_composite_edgeless_one_layer', factory: () => postProcessEffects.createHeightFog(false, false, false),
                  when: (_u, level) => !level.fogEdgeRays && !level.fogSkyEdges },
                { key: 'fog_composite_edgeless', factory: () => postProcessEffects.createHeightFog(false, false), when: (_u, level) => !level.fogEdgeRays },
            ],
        },
    ],
    uniforms: [
        // Per WORLD unit at the base height: the share of light a unit of fog takes out.
        { name: 'u_density', label: 'Density', min: 0, max: 0.05, step: 0.00001, defaultValue: 0.0015, worldUnits: -1, volumeBlend: 'setting' },
        // How fast the fog thins with height; 0 is a fog of one density at every height.
        { name: 'u_heightFalloff', label: 'Height Falloff', min: 0, max: 0.1, step: 0.0005, defaultValue: 0.003, worldUnits: -1, volumeBlend: 'setting' },
        // Where the fog is thickest: the floor of the country it lies in. The slider spans a sea to a high plain; a dial takes
        // any height typed, so a valley kilometres up is written as it is (uniformIsChoice).
        { name: 'u_baseHeight', label: 'Base Height', min: -10000, max: 200000, step: 10, defaultValue: 0, worldUnits: 1, volumeBlend: 'setting' },
        // On a planet the fog's height is the height above the ground's sphere, not world Y: the radius, above 0, turns that on, and the centre is where the planet stands.
        { name: 'u_planetRadius', label: 'Planet Radius', min: 0, max: 100000000, step: 100, defaultValue: 0, volumeBlend: 'setting' },
        { name: 'u_planetX', label: 'Planet Centre X', min: -100000000, max: 100000000, step: 100, defaultValue: 0, volumeBlend: 'setting' },
        { name: 'u_planetY', label: 'Planet Centre Y', min: -100000000, max: 100000000, step: 100, defaultValue: 0, volumeBlend: 'setting' },
        { name: 'u_planetZ', label: 'Planet Centre Z', min: -100000000, max: 100000000, step: 100, defaultValue: 0, volumeBlend: 'setting' },
        { name: 'u_startDistance', label: 'Start Distance', min: 0, max: 3000, step: 10, defaultValue: 0, worldUnits: 1, volumeBlend: 'setting' },
        // Older inspector versions serialized u_fogSkyDistance as an internal default in reference units.
        { name: 'u_skyFogDistance', label: 'Sky Fog Distance', min: 0.01, max: 1000000000, step: 1, defaultValue: HEIGHT_FOG_SKY_DISTANCE, worldUnits: 1, volumeBlend: 'setting' },
        // Both analytic haze and scattered sunlight use this multiplier to fade the resolved fog.
        { name: 'u_maxOpacity', label: 'Max Opacity', min: 0, max: 1, step: 0.01, defaultValue: 1, volumeBlend: 'strength' },
        // 1: the sun is the scene's own directional light — its direction and colour — and the two angles below are
        // only what a scene with no sun falls back to. 0: the angles are the sun.
        { name: 'u_followSun', label: 'Follow Scene Sun', min: 0, max: 1, step: 1, defaultValue: 1, volumeBlend: 'setting' },
        { name: 'u_requireSceneSun', label: 'Require Scene Sun', min: 0, max: 1, step: 1, defaultValue: 0, internal: true },
        // Where the sun is when it is not followed, to colour the haze toward it: degrees from +Z toward +X, and above the horizon.
        { name: 'u_sunAzimuth', label: 'Sun Azimuth', min: 0, max: 360, step: 1, defaultValue: 40, volumeBlend: 'heading' },
        { name: 'u_sunElevation', label: 'Sun Elevation', min: -90, max: 90, step: 1, defaultValue: 25, volumeBlend: 'setting' },
        { name: 'u_inscatter', label: 'Sun Glow', min: 0, max: 2, step: 0.01, defaultValue: 0.6, volumeBlend: 'setting' },
        { name: 'u_sunExponent', label: 'Glow Sharpness', min: 1, max: 64, step: 1, defaultValue: 8, volumeBlend: 'setting' },
        // How much of the sky takes the horizon haze; 0 leaves the sky untouched.
        { name: 'u_skyFog', label: 'Sky Haze', min: 0, max: 1, step: 0.01, defaultValue: 0.8, volumeBlend: 'setting' },
        // 1: the colour is what the fog does to the sky's light, and the haze darkens with the sky at dusk and at night. 0: the colour is
        // the light the fog gives, the same at every hour (a scene with no sky to light it, or one that never changes its time of day).
        { name: 'u_skyLit', label: 'Lit by Sky', min: 0, max: 1, step: 0.01, defaultValue: 0, volumeBlend: 'setting' },
        // How much of the sun's light through the haze comes from walking the air against the shadow map, so a
        // building's shadow is dark fog and the gap between two of them a beam. 0 is the glow alone; it needs a
        // directional light that casts a shadow, and costs 24 taps a pixel.
        { name: 'u_volumetric', label: 'Volumetric Light', min: 0, max: 1, step: 0.01, defaultValue: 0, volumeBlend: 'setting' },
        // How far from the camera the air is walked: beyond it, the fog keeps its analytic glow without traced shafts.
        { name: 'u_volumeRange', label: 'Volumetric Range', min: 100, max: 1000000, step: 100, defaultValue: 3000, worldUnits: 1, volumeBlend: 'setting' },
        // The shafts are walked with half the steps each frame, from a place that moves frame to frame, and averaged with what the
        // frames before walked where the camera saw the same surface: the full walk's light for half its cost. A texel with no such
        // past (a cut, an edge just uncovered) walks every step. Off, each frame walks every step on its own.
        { name: 'u_temporal', label: 'Reuse Previous Frames', min: 0, max: 1, step: 1, defaultValue: 1, volumeBlend: 'setting' },
        // How much the sky's clouds cut the beams: a gap in them is a shaft, and what they cover is dark air. It follows the clouds
        // of a skyAtmosphere that has Cloud Shadows above 0 (the clouds are then fixed to the world, so the shafts stand where they do).
        { name: 'u_cloudShade', label: 'Cloud Shafts', min: 0, max: 1, step: 0.01, defaultValue: 0, volumeBlend: 'setting' },
        // What it reads of that sky, written each frame from the sky effect (see applyCloudsToFog).
        { name: 'u_skyCover', label: 'Sky Cover', min: 0, max: 1, step: 0.01, defaultValue: 0, internal: true },
        { name: 'u_skyBase', label: 'Sky Cloud Base', min: 0.2, max: 10, step: 0.1, defaultValue: 1.5, internal: true },
        { name: 'u_skyThickness', label: 'Sky Cloud Thickness', min: 0.2, max: 8, step: 0.1, defaultValue: 2.5, internal: true },
        { name: 'u_skyAltitude', label: 'Sky Altitude', min: 0, max: 20, step: 0.1, defaultValue: 0.1, internal: true },
        { name: 'u_skyPlanetRadius', label: 'Sky Planet Radius', min: 0, max: 1e8, step: 100, defaultValue: 0, internal: true },
        ...['X', 'Y', 'Z'].map((axis) => ({
            name: `u_skyPlanet${axis}`, label: `Sky Planet Centre ${axis}`, min: -1e8, max: 1e8, step: 1, defaultValue: 0, internal: true,
        })),
        { name: 'u_skyUnits', label: 'Sky Units per km', min: 1, max: 100000, step: 1, defaultValue: 1000, internal: true },
        { name: 'u_skySigma', label: 'Sky Cloud Density', min: 0, max: 10, step: 0.1, defaultValue: CLOUD_EXTINCTION.clear, internal: true },
        { name: 'u_skyUpperSigma', label: 'Upper Cloud Density', min: 0, max: 10, step: 0.1, defaultValue: CLOUD_EXTINCTION.clear, internal: true },
        { name: 'u_skyDriftX', label: 'Sky Drift X', min: -1e8, max: 1e8, step: 0.01, defaultValue: 0, internal: true },
        { name: 'u_skyEvolve', label: 'Sky Evolve', min: 0, max: 1e8, step: 0.01, defaultValue: 0, internal: true },
        { name: 'u_skyScale', label: 'Sky Cloud Scale', min: 0.1, max: 8, step: 0.05, defaultValue: 1, internal: true },
        { name: 'u_skySoftness', label: 'Sky Cloud Softness', min: 0.02, max: 1, step: 0.01, defaultValue: 0.22, internal: true },
        { name: 'u_skyDriftZ', label: 'Sky Drift Z', min: -1e8, max: 1e8, step: 0.01, defaultValue: 0, internal: true },
        { name: 'u_cloudMaskTile', label: 'Sky Cloud Mask Tile', min: 0, max: 100, step: 0.1, defaultValue: 0, internal: true },
        { name: 'u_cloudMask2Tile', label: 'Sky Cloud Mask 2 Tile', min: 0, max: 100, step: 0.1, defaultValue: 0, internal: true },
    ],
    textures: [
        { name: 'u_cloudMask', label: 'Sky Cloud Mask', internal: true },
        { name: 'u_cloudMask2', label: 'Sky Cloud Mask 2', internal: true },
    ],
    colors: [
        { name: 'u_fogColor', label: 'Colour', defaultValue: { r: 0.62, g: 0.7, b: 0.8, a: 1 } },
        { name: 'u_sunColor', label: 'Sun Colour', defaultValue: { r: 1, g: 0.82, b: 0.55, a: 1 } },
    ],
});

registerEffect({
    type: 'ssgi',
    label: 'Screen Space GI',
    factory: () => postProcessEffects.createSsgiApply(),
    uniforms: [
        // How much of the bounced light is added: 1 is what the surfaces gave out, scaled by the receiver's colour.
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 4, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // A WORLD length: how far from a surface the rays look for something to bounce light from.
        { name: 'u_radius', label: 'Radius', min: 0.05, max: 1500, step: 0.05, defaultValue: 150, worldUnits: 1 },
        // A WORLD length: how thick a thing the rays can land on, so a far wall is not taken for the one beside it.
        { name: 'u_thickness', label: 'Thickness', min: 0.01, max: 300, step: 0.01, defaultValue: 30, worldUnits: 1 },
        // Brighter than this a surface does not bounce, so one lamp does not light the street from a single pixel.
        { name: 'u_maxBounce', label: 'Max Bounce', min: 0.5, max: 16, step: 0.5, defaultValue: 3 },
    ],
    // What each surface receives, at half size and in a float; then the neighbours on the same surface averaged and added.
    multiPass: [
        { name: 'ssgi_gather', factory: () => postProcessEffects.createSsgiGather(), scale: 0.5, minScale: 0.125 },
        { name: 'ssgi_apply', factory: () => postProcessEffects.createSsgiApply() },
    ],
});

registerEffect({
    type: 'contactShadows',
    label: 'Contact Shadows',
    factory: () => postProcessEffects.createContactShadows(),
    uniforms: [
        // How dark a contact shadow is.
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 0.6, neutralValue: 0 },
        // A WORLD length: how far from a surface the ray looks for something standing in the light's way.
        { name: 'u_length', label: 'Length', min: 5, max: 600, step: 1, defaultValue: 60, worldUnits: 1 },
        // A WORLD length: how thick a thing can be and still shadow, so a far wall does not shadow what is in front of it.
        { name: 'u_thickness', label: 'Thickness', min: 0.5, max: 80, step: 0.5, defaultValue: 8, worldUnits: 1 },
        { name: 'u_followSun', label: 'Follow Scene Sun', min: 0, max: 1, step: 1, defaultValue: 1, volumeBlend: 'setting' },
        { name: 'u_sunAzimuth', label: 'Sun Azimuth', min: 0, max: 360, step: 1, defaultValue: 40, volumeBlend: 'heading' },
        { name: 'u_sunElevation', label: 'Sun Elevation', min: -90, max: 90, step: 1, defaultValue: 35, volumeBlend: 'setting' },
        // WORLD lengths from the eye: contact shadows are a detail of what is near, and fade out between these two.
        { name: 'u_fadeStart', label: 'Fade Start', min: 0, max: 100000, step: 50, defaultValue: 1500, worldUnits: 1 },
        { name: 'u_fadeEnd', label: 'Fade End', min: 0, max: 100000, step: 50, defaultValue: 3000, worldUnits: 1 },
        // Degrees: how wide the light is seen from a shadowed point. Above 0 the edge is graded over that cone (four rays
        // averaged) instead of cut on the depth buffer's pixels; 0 is a point light's hard edge, one ray instead of four.
        { name: 'u_softness', label: 'Softness', min: 0, max: 20, step: 0.1, defaultValue: 1.5 },
    ],
    // The march at the size the quality level gives it, then laid over the picture at full size, read back from the march's
    // pixels on the same surface.
    multiPass: [
        { name: 'contact_march', factory: () => postProcessEffects.createContactShadowsMarch(), scale: 1, minScale: 0.25 },
        { name: 'contact_apply', factory: () => postProcessEffects.createContactShadowsApply() },
    ],
    builtinTextures: { u_blueNoise: BLUE_NOISE },
});

registerEffect({
    type: 'lightShafts',
    label: 'Light Shafts',
    factory: () => postProcessEffects.createLightShafts(),
    multiPass: [
        // All screen rays see the same solar disc. Measure its visible fraction once per view.
        { name: 'shafts_source', factory: () => postProcessEffects.createLightShafts('source'), scale: 0.01,
            uniforms: { u_targetWidth: 1, u_targetHeight: 1 } },
        { name: 'lightShafts', factory: () => postProcessEffects.createLightShafts('apply') },
    ],
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 3, step: 0.01, defaultValue: 0.6, neutralValue: 0 },
        { name: 'u_followSun', label: 'Follow Scene Sun', min: 0, max: 1, step: 1, defaultValue: 1, volumeBlend: 'setting' },
        { name: 'u_sunAzimuth', label: 'Sun Azimuth', min: 0, max: 360, step: 1, defaultValue: 40, volumeBlend: 'heading' },
        { name: 'u_sunElevation', label: 'Sun Elevation', min: -90, max: 90, step: 1, defaultValue: 25, volumeBlend: 'setting' },
        // Per step of the march: lower fades the shafts sooner along their length.
        { name: 'u_decay', label: 'Decay', min: 0.8, max: 1, step: 0.005, defaultValue: 0.96 },
        // How much of the way to the sun each pixel looks: shorter shafts at lower values.
        { name: 'u_reach', label: 'Reach', min: 0.1, max: 1, step: 0.01, defaultValue: 0.6 },
    ],
    colors: [
        { name: 'u_sunColor', label: 'Sun Colour', defaultValue: { r: 1, g: 0.85, b: 0.6, a: 1 } },
    ],
});

registerEffect({
    type: 'autoExposure',
    label: 'Auto Exposure',
    factory: () => postProcessEffects.createAutoExposureApply(),
    uniforms: [
        // Stops added to the exposure the measurement chose: the look of a scene that should be
        // darker or brighter than middle grey.
        { name: 'u_bias', label: 'Compensation (EV)', min: -4, max: 4, step: 0.1, defaultValue: 0, neutralValue: 0 },
        // Stops per second's worth of rate, in each direction: an eye adapts to light faster than to dark.
        { name: 'u_speedUp', label: 'Brighten Speed', min: 0.1, max: 20, step: 0.1, defaultValue: 3 },
        { name: 'u_speedDown', label: 'Darken Speed', min: 0.1, max: 20, step: 0.1, defaultValue: 1 },
        { name: 'u_minEV', label: 'Min EV', min: -10, max: 0, step: 0.5, defaultValue: -4 },
        { name: 'u_maxEV', label: 'Max EV', min: 0, max: 10, step: 0.5, defaultValue: 4 },
        // Where the picture is measured: 0 the whole of it, 1 weighted toward the middle (a soft falloff), 2 a disc at the
        // middle and nothing else — a bright window behind a dark face stops deciding the exposure of the face.
        { name: 'u_metering', label: 'Metering (0 avg, 1 centre, 2 spot)', min: 0, max: 2, step: 1, defaultValue: 0 },
        // How far the centre-weighted falloff, or the spot, reaches: a share of the picture's height... of its width from the centre.
        { name: 'u_meterSize', label: 'Meter Size', min: 0.02, max: 1, step: 0.01, defaultValue: 0.35 },
        // Lower the sky's contribution to the meter in backlit views. This leaves its displayed colour in the same exposure.
        { name: 'u_meterSkyWeight', label: 'Sky Meter Weight', min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
    // A few texels measure the picture, one texel keeps the exposure from frame to frame,
    // and the last pass applies it to the scene.
    multiPass: [
        { name: 'ae_measure', factory: () => postProcessEffects.createAutoExposureMeasure(), scale: 0.0625,
            uniforms: { u_targetWidth: 16, u_targetHeight: 16 } },
        { name: 'ae_adapt', factory: () => postProcessEffects.createAutoExposureAdapt(), scale: 0.01, uniforms: { u_feedbackWidth: 1, u_feedbackHeight: 1 } },
        { name: 'ae_apply', factory: () => postProcessEffects.createAutoExposureApply() },
    ],
});

registerEffect({
    type: 'localExposure',
    label: 'Local Exposure',
    factory: () => localExposurePasses.createLocalExposureApply(),
    // Each part of the picture exposed for itself: a dark room and the bright window in it both seen. Put it after Auto Exposure
    // (it pulls toward that one's middle grey) and before the tone mapping.
    uniforms: [
        // How much of a bright region's distance above middle grey is kept: 1 leaves it, 0.5 halves it in stops.
        { name: 'u_highlightContrast', label: 'Highlight Contrast', min: 0, max: 1, step: 0.01, defaultValue: 0.65, neutralValue: 1 },
        // The same below middle grey: lower lifts the shadows more, and their noise with them.
        { name: 'u_shadowContrast', label: 'Shadow Contrast', min: 0, max: 1, step: 0.01, defaultValue: 0.65, neutralValue: 1 },
        // The contrast of what is smaller than the surroundings: edges and texture. 1 keeps it as it was.
        { name: 'u_detail', label: 'Detail Strength', min: 0, max: 2, step: 0.01, defaultValue: 1, neutralValue: 1 },
        // Stops added to the grey the picture is pulled toward.
        { name: 'u_middle', label: 'Middle Grey (EV)', min: -4, max: 4, step: 0.1, defaultValue: 0, neutralValue: 0 },
        // How far the surroundings of a pixel reach, as a share of the picture's height.
        { name: 'u_radius', label: 'Radius', min: 0.02, max: 0.5, step: 0.01, defaultValue: 0.12 },
        // The step in brightness, in stops, the surroundings stop at. Lower follows edges closer; higher is smoother and halos sooner.
        { name: 'u_edge', label: 'Edge Stops', min: 0.1, max: 8, step: 0.1, defaultValue: 0.5 },
    ],
    // The picture's log luminance at an eighth of its size, blurred along x then y by a filter that stops at edges, then the scene scaled by it.
    multiPass: [
        { name: 'le_measure', factory: () => localExposurePasses.createLocalExposureMeasure(), scale: 0.125 },
        { name: 'le_blur_x', factory: () => localExposurePasses.createLocalExposureBlur(0), scale: 0.125 },
        { name: 'le_blur_y', factory: () => localExposurePasses.createLocalExposureBlur(1), scale: 0.125 },
        { name: 'le_apply', factory: () => localExposurePasses.createLocalExposureApply() },
    ],
});

registerEffect({
    type: 'depthOfField',
    label: 'Depth of Field',
    factory: () => postProcessEffects.createDofGather(),
    uniforms: [
        // Distance along the view axis to the focal plane, in world units.
        { name: 'u_focusDistance', label: 'Focus Distance', min: 1, max: 5000, step: 1, defaultValue: 600, worldUnits: 1 },
        // 1: the lens focuses on the surface under the focus point, and glides there at Focus Speed.
        { name: 'u_autoFocus', label: 'Auto Focus', min: 0, max: 1, step: 1, defaultValue: 0, neutralValue: 0 },
        // Where on the screen the auto-focus looks, as a share of its width from the left and of its height from the top.
        { name: 'u_focusX', label: 'Focus Point X', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
        { name: 'u_focusY', label: 'Focus Point Y', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
        { name: 'u_focusSpeed', label: 'Focus Speed', min: 0.1, max: 40, step: 0.1, defaultValue: 5 },
        // How deep a slab around it stays sharp, before the blur starts.
        { name: 'u_focusRange', label: 'Focus Range', min: 0, max: 2000, step: 1, defaultValue: 100, worldUnits: 1 },
        // The blur, in pixels, of something infinitely far: a bigger lens blurs sooner and harder.
        { name: 'u_aperture', label: 'Aperture (px)', min: 0, max: 64, step: 0.5, defaultValue: 24, neutralValue: 0 },
        { name: 'u_maxBlur', label: 'Max Blur (px)', min: 1, max: 32, step: 0.5, defaultValue: 14 },
        // The shape of the aperture: 0 a circle, 3 or more the number of blades of a polygon.
        { name: 'u_blades', label: 'Aperture Blades (0 = round)', min: 0, max: 9, step: 1, defaultValue: 0 },
        { name: 'u_bokehRotation', label: 'Blade Rotation', min: 0, max: 360, step: 1, defaultValue: 0 },
        // How much more a bright point counts in the blur: a lamp out of focus is a bright shape, not a smear.
        { name: 'u_highlight', label: 'Highlight Boost', min: 0, max: 8, step: 0.1, defaultValue: 0 },
    ],
    // Where the lens is focused, how blurred each pixel is, and the blur: the first is a few texels and the
    // engine keeps it from frame to frame, so an auto-focus glides.
    multiPass: [
        { name: 'dof_focus', factory: () => postProcessEffects.createDofFocus(), scale: 0.01 },
        { name: 'dof_coc', factory: () => postProcessEffects.createDofCoc() },
        { name: 'dof_gather', factory: () => postProcessEffects.createDofGather() },
    ],
});

registerEffect({
    type: 'rain',
    label: 'Rain',
    factory: () => postProcessEffects.createRain(),
    uniforms: [
        // How much rain falls: the share of the precipitation lattice's falls that do (render/precipitation.ts).
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 2, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // How wet the ground is: how far it darkens and how clearly the rings read.
        { name: 'u_wetness', label: 'Wetness', min: 0, max: 1, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // The slant of the fall, and how fast it falls.
        { name: 'u_wind', label: 'Wind', min: -1, max: 1, step: 0.01, defaultValue: 0.15 },
        { name: 'u_speed', label: 'Speed', min: 0.2, max: 6, step: 0.1, defaultValue: 1.6 },
        { name: 'u_streakLength', label: 'Streak Length', min: 0.05, max: 0.9, step: 0.01, defaultValue: 0.3 },
        // The project's world units a metre: the rings on puddles are a raindrop's size whatever the scale. Set by the units, not authored.
        { name: 'u_metre', label: 'Metre', min: 0.01, max: 1000000, step: 1, defaultValue: 100, worldUnits: 1, internal: true },
        // How far from the camera, in world units, the map of what stands over each place reaches: ground under an awning
        // inside it stays dry. The map is the scene drawn from straight above, so this is also how much of it costs.
        { name: 'u_shelterRange', label: 'Shelter Range', min: 100, max: 30000, step: 100, defaultValue: 3000, worldUnits: 1 },
        // How much of the flat ground is standing water, and how big the pools are (a WORLD length).
        // The reflections effect draws the same pools when it is given the same two numbers.
        { name: 'u_puddles', label: 'Puddles', min: 0, max: 1, step: 0.01, defaultValue: 0.3, neutralValue: 0 },
        { name: 'u_puddleScale', label: 'Puddle Size', min: 40, max: 2000, step: 10, defaultValue: PUDDLE_NOISE.defaultSize, worldUnits: 1 },
        // How water changes wet surfaces: porous ones darken, film roughness on ground and puddles, and light glints.
        { name: 'u_wetDarken', label: 'Wet Darkening', min: 0, max: 1, step: 0.01, defaultValue: 0.45 },
        { name: 'u_wetSaturation', label: 'Wet Saturation', min: 0, max: 1, step: 0.01, defaultValue: 0.3 },
        { name: 'u_wetGloss', label: 'Film Roughness', min: 0.02, max: 1, step: 0.01, defaultValue: 0.2 },
        { name: 'u_puddleGloss', label: 'Puddle Roughness', min: 0.01, max: 1, step: 0.01, defaultValue: 0.05 },
        { name: 'u_wetGlint', label: 'Wet Glint', min: 0, max: 4, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // Water running down the walls the rain beats on, while it falls: how strongly, a rivulet's width and how far apart they run
        // (metres), and how fast the beads in them slide down (metres a second).
        { name: 'u_rivulets', label: 'Rivulets', min: 0, max: 2, step: 0.01, defaultValue: 1, neutralValue: 0 },
        { name: 'u_rivuletWidth', label: 'Rivulet Width', min: 0.001, max: 0.05, step: 0.001, defaultValue: 0.008 },
        { name: 'u_rivuletSpacing', label: 'Rivulet Spacing', min: 0.01, max: 1, step: 0.01, defaultValue: 0.06 },
        { name: 'u_rivuletSpeed', label: 'Rivulet Speed', min: 0, max: 2, step: 0.01, defaultValue: 0.15 },
        // How long the ground takes to get as wet as Wetness says and to dry, and the puddles to fill (only while rain falls) and to
        // dry, in seconds. Where the map about the eye does not reach the ground is as the weather says at once.
        ...WET_TIME_UNIFORMS,
        ...WET_MAP_UNIFORMS,
        // How much snow falls; 0 is none. Snow neither wets the ground nor rings it.
        { name: 'u_snowfall', label: 'Snowfall', min: 0, max: 2, step: 0.01, defaultValue: 0, neutralValue: 0 },
        // How the drops, flakes, splashes and rings look; metres and seconds, so a look holds at any world scale. The defaults are
        // real rain's: a toon look widens and brightens them, or gives each a texture.
        { name: 'u_streakWidth', label: 'Streak Width', min: 0.001, max: 0.2, step: 0.001, defaultValue: 0.012 },
        { name: 'u_streakBrightness', label: 'Streak Brightness', min: 0, max: 4, step: 0.01, defaultValue: 0.35 },
        { name: 'u_flakeSize', label: 'Flake Size', min: 0.005, max: 0.5, step: 0.005, defaultValue: 0.04 },
        { name: 'u_flakeBrightness', label: 'Flake Brightness', min: 0, max: 4, step: 0.01, defaultValue: 0.9 },
        // A splash: the droplets it throws, how big and bright they are, how fast they are thrown, and how long it lasts. 0 droplets
        // leaves only the bright point where the drop landed.
        { name: 'u_splashDroplets', label: 'Splash Droplets', min: 0, max: 8, step: 1, defaultValue: 4 },
        // 0 by default: a flat bright point and a few dots read as specks laid on water, not as drops landing on it. A size turns them on.
        { name: 'u_splashSize', label: 'Splash Size', min: 0, max: 0.3, step: 0.001, defaultValue: 0, neutralValue: 0 },
        { name: 'u_splashBrightness', label: 'Splash Brightness', min: 0, max: 4, step: 0.01, defaultValue: 0.9 },
        { name: 'u_splashSpeed', label: 'Splash Speed', min: 0, max: 4, step: 0.01, defaultValue: 1 },
        { name: 'u_splashLife', label: 'Splash Life', min: 0.05, max: 1.5, step: 0.01, defaultValue: 0.3 },
        // The rings a drop opens on water and puddles: how fast they run (m/s), how long they last (s), a crest's width (m) and how
        // strongly they catch the light. A ring is gone before it is a quarter metre across, however long it is given.
        { name: 'u_ringSpeed', label: 'Ring Speed', min: 0.02, max: 1, step: 0.01, defaultValue: 0.25 },
        { name: 'u_ringLife', label: 'Ring Life', min: 0.05, max: 2, step: 0.01, defaultValue: 0.5 },
        { name: 'u_ringWidth', label: 'Ring Width', min: 0.001, max: 0.05, step: 0.001, defaultValue: 0.006 },
        { name: 'u_ringStrength', label: 'Ring Strength', min: 0, max: 4, step: 0.01, defaultValue: 1, neutralValue: 0 },
    ],
    textures: [
        // What each is drawn with instead of the built-in soft streak and dot: its alpha is the shape, its colour tints it. A streak's
        // texture runs tail (v 0) to head (v 1).
        { name: 'u_streakTexture', label: 'Streak Texture' },
        { name: 'u_flakeTexture', label: 'Flake Texture' },
        { name: 'u_splashTexture', label: 'Splash Texture' },
        { name: WET_MAP_TEXTURE, label: 'Wet Map', internal: true },
    ],
    colors: [
        { name: 'u_streakColor', label: 'Streak Colour', defaultValue: { r: 0.78, g: 0.82, b: 0.9, a: 1 } },
        { name: 'u_flakeColor', label: 'Flake Colour', defaultValue: { r: 0.78, g: 0.82, b: 0.9, a: 1 } },
        { name: 'u_splashColor', label: 'Splash Colour', defaultValue: { r: 0.78, g: 0.82, b: 0.9, a: 1 } },
    ],
});

registerEffect({
    type: 'snowCover',
    label: 'Snow Cover',
    factory: () => postProcessEffects.createSnowCover(),
    uniforms: [
        // How much lies: a dusting in the low places at a little, everything closed over at 1.
        { name: 'u_amount', label: 'Amount', min: 0, max: 1, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // The height it stops at, in world units, and how far it thins out above that.
        { name: 'u_snowLine', label: 'Snow Line', min: -100000, max: 100000, step: 1, defaultValue: -100000, worldUnits: 1 },
        { name: 'u_snowLineBand', label: 'Snow Line Band', min: 0, max: 100000, step: 1, defaultValue: 100, worldUnits: 1 },
        // How much a surface must face up to hold it: 1 only the flat, 0 almost a wall.
        { name: 'u_slopeLimit', label: 'Slope Limit', min: 0, max: 1, step: 0.01, defaultValue: 0.55 },
        // The world size of the drifts.
        { name: 'u_grainScale', label: 'Drift Size', min: 1, max: 100000, step: 1, defaultValue: SNOW_DRIFT_NOISE.defaultSize, worldUnits: 1 },
        // The same map of what stands over each place as the rain's: no snow under an awning.
        { name: 'u_shelterRange', label: 'Shelter Range', min: 100, max: 30000, step: 100, defaultValue: 3000, worldUnits: 1 },
    ],
    colors: [
        { name: 'u_snowColor', label: 'Snow Colour', defaultValue: { r: 0.92, g: 0.95, b: 1, a: 1 } },
    ],
});

registerEffect({
    type: 'ssao',
    label: 'Ambient Occlusion',
    factory: () => postProcessEffects.createSsaoAo(),
    // Four knobs, each a term in the estimator. Sample count, spiral turns and
    // the blur's slope limit stay constants in the shader: a number nobody can
    // set right is not a setting, it is a way to break the effect.
    uniforms: [
        // A WORLD length: positions come back in world space, so this is "how far
        // around a point counts as its neighbourhood", not a pixel count.
        { name: 'u_radius', label: 'Radius', min: 0.01, max: 400, step: 0.01, defaultValue: 60, worldUnits: 1 },
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 2, step: 0.01, defaultValue: 1 },
        // How far above the tangent plane a sample must sit to count. This is
        // what keeps a flat floor from occluding itself into grey.
        { name: 'u_bias', label: 'Bias', min: 0, max: 0.6, step: 0.005, defaultValue: 0.12 },
        // Contrast on the finished term; neutral at 1, so a blend toward "no
        // effect" has to fade toward 1 and not 0.
        { name: 'u_power', label: 'Power', min: 0.5, max: 4, step: 0.05, defaultValue: 1.6, neutralValue: 1 },
    ],
    // Half resolution for the three passes that carry the term, full for the one
    // that applies it — the chain's last pass feeds the blit and is full size
    // regardless, so the composite is where the upsample has to happen.
    multiPass: [
        { name: 'ssao_ao', factory: () => postProcessEffects.createSsaoAo(), scale: 0.5, minScale: 0.25 },
        { name: 'ssao_blur_x', factory: () => postProcessEffects.createSsaoBlur(0), scale: 0.5, minScale: 0.25 },
        { name: 'ssao_blur_y', factory: () => postProcessEffects.createSsaoBlur(1), scale: 0.5, minScale: 0.25 },
        { name: 'ssao_composite', factory: () => postProcessEffects.createSsaoComposite() },
    ],
});

registerEffect({
    type: 'subsurface',
    label: 'Subsurface Scattering',
    factory: () => subsurfacePasses.createSubsurface(0),
    // Light that enters a marked surface and leaves it nearby: the lit picture blurred along the surface, each colour by its
    // own amount. Which surfaces: the ones whose material holds a Subsurface above zero (the Model material's `u_subsurface`).
    uniforms: [
        // A world length: how far the widest colour travels. Skin is a few millimetres; wax and marble are centimetres.
        { name: 'u_width', label: 'Width', min: 0.1, max: 80, step: 0.1, defaultValue: 8 },
        { name: 'u_strength', label: 'Strength', min: 0, max: 1, step: 0.01, defaultValue: 1, neutralValue: 0 },
    ],
    // The colour sets the proportions between the channels: the brightest travels the full width.
    colors: [
        { name: 'u_color', label: 'Scatter Colour', defaultValue: { r: 1, g: 0.45, b: 0.25, a: 1 } },
    ],
    multiPass: [
        { name: 'sss_x', factory: () => subsurfacePasses.createSubsurface(0) },
        { name: 'sss_y', factory: () => subsurfacePasses.createSubsurface(1) },
    ],
});

registerEffect({
    type: 'gtao',
    label: 'Ground-Truth Ambient Occlusion',
    factory: () => gtaoPasses.createGtaoAo(),
    // The horizon-based estimator in place of the ring of samples: no bias to tune against a surface occluding itself,
    // so a flat floor stays white and a crease darkens by how closed it really is. It shares SSAO's depth-aware filters.
    uniforms: [
        { name: 'u_radius', label: 'Radius', min: 0.01, max: 500, step: 0.01, defaultValue: 80, worldUnits: 1 },
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 2, step: 0.01, defaultValue: 1 },
        { name: 'u_power', label: 'Power', min: 0.5, max: 4, step: 0.05, defaultValue: 1.4, neutralValue: 1 },
        // 0 trusts every occluder to be as tall as it looks; 1 lets a thin one (a railing, a leaf) be seen past.
        { name: 'u_thickness', label: 'Thickness', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
    ],
    multiPass: [
        { name: 'gtao_ao', factory: () => gtaoPasses.createGtaoAo(), scale: 0.5, minScale: 0.25 },
        { name: 'gtao_blur_x', factory: () => postProcessEffects.createSsaoBlur(0), scale: 0.5, minScale: 0.25 },
        { name: 'gtao_blur_y', factory: () => postProcessEffects.createSsaoBlur(1), scale: 0.5, minScale: 0.25 },
        { name: 'gtao_composite', factory: () => postProcessEffects.createSsaoComposite('gtao') },
    ],
    builtinTextures: { u_blueNoise: BLUE_NOISE },
});

registerEffect({
    type: 'ssr',
    label: 'Screen Space Reflections',
    factory: () => postProcessEffects.createSsrApply(),
    // The depth's pyramid of nearest depths, which a ray skips empty screen through; one ray a pixel at half size, drawn from each
    // surface's roughness lobe; then the neighbours' rays on the same surface, the frames before carried with it, and the result laid
    // over the picture.
    multiPass: [
        ...Array.from({ length: SSR_DEPTH_LEVELS }, (_, i) => ({
            name: `ssr_depth${i + 1}`,
            factory: () => postProcessEffects.createSsrDepthLevel(i === 0),
            scale: 0.5 ** (i + 1),
        })),
        // The levels laid side by side in one texture, which is all of them the trace has a texture unit for.
        { name: 'ssr_depth', factory: () => postProcessEffects.createSsrDepthAtlas(), scale: 0.75 },
        { name: 'ssr_trace', factory: () => postProcessEffects.createSsrTrace(), scale: 0.5, minScale: 0.125 },
        { name: 'ssr_resolve', factory: () => postProcessEffects.createSsrResolve() },
        { name: 'ssr_temporal', factory: () => postProcessEffects.createSsrTemporal() },
        { name: 'ssr_apply', factory: () => postProcessEffects.createSsrApply() },
    ],
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 2, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // A WORLD length: the farthest a reflected ray may find something. The ray skips empty screen a pyramid cell at a time,
        // so a longer reach costs little and a wall across the street reflects in a puddle; this only stops a reflection of
        // what is farther than it (200 m at 100 units a metre by default).
        { name: 'u_maxDistance', label: 'Max Distance', min: 10, max: 100000, step: 10, defaultValue: 20000, worldUnits: 1 },
        // How far behind a visible surface a ray may pass and still count as having hit it.
        { name: 'u_thickness', label: 'Thickness', min: 1, max: 200, step: 1, defaultValue: 12, worldUnits: 1 },
        // 1 = only surfaces that face up reflect (wet ground, polished floors, and not the walls beside them);
        // 0 = any surface smooth enough to show a reflection does.
        { name: 'u_floorBias', label: 'Floor Bias', min: 0, max: 1, step: 0.01, defaultValue: 0 },
        // Standing water: flat, and a mirror. Give it the same two numbers as the Rain effect's puddles
        // and the pools it darkens are the pools that reflect.
        { name: 'u_puddles', label: 'Puddles', min: 0, max: 1, step: 0.01, defaultValue: 0, neutralValue: 0 },
        { name: 'u_puddleScale', label: 'Puddle Size', min: 40, max: 2000, step: 10, defaultValue: PUDDLE_NOISE.defaultSize, worldUnits: 1 },
        // Surfaces rougher than this reflect nothing and cost nothing: the ray is never marched for them.
        { name: 'u_maxRoughness', label: 'Max Roughness', min: 0.05, max: 1, step: 0.01, defaultValue: 0.75 },
        // How wet the ground is: wet is smoother, so it reflects. Give it the Rain effect's wetness.
        { name: 'u_wetness', label: 'Wetness', min: 0, max: 1, step: 0.01, defaultValue: 0, neutralValue: 0 },
        // Where the ray finds nothing on screen, how much of the environment's reflection takes its place: the sky
        // in a puddle, and what is past the edge of the picture.
        { name: 'u_skyReflection', label: 'Sky Reflection', min: 0, max: 1, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // How wet the ground about the eye has got and where its pools stand: the rain's map, written each frame.
        ...WET_MAP_UNIFORMS,
    ],
    textures: [
        { name: WET_MAP_TEXTURE, label: 'Wet Map', internal: true },
    ],
});

registerEffect({
    type: 'taa',
    label: 'Temporal Anti-Aliasing',
    factory: () => postProcessEffects.createTaa(),
    // One knob: how much of each frame is the new one. The camera shift, the history
    // and last frame's camera are the engine's, not the effect's — they are not settings.
    uniforms: [
        // Lower is smoother and slower to follow a change; 1 is no accumulation at all,
        // which is what a blend toward "no effect" fades to.
        { name: 'u_blend', label: 'Blend', min: 0.02, max: 1, step: 0.01, defaultValue: 0.1, neutralValue: 1 },
        // 1 follows a surface that moved by itself by its own displacement; 0 trusts the camera's alone, which
        // is what every pixel gets where nothing moved — and what a moving one smears with.
        { name: 'u_objectMotion', label: 'Object Motion', min: 0, max: 1, step: 1, defaultValue: 1, neutralValue: 1 },
    ],
});

registerEffect({
    type: 'tsr',
    label: 'Temporal Upscaling',
    factory: () => postProcessEffects.createTsr(),
    // The picture before it is drawn at the quality level's render scale; this makes it the size of the screen again, from the shift
    // each frame was drawn with and the frames before. What comes after it runs at the screen's size. At a scale of 1 it is TAA.
    uniforms: [
        { name: 'u_blend', label: 'Blend', min: 0.02, max: 1, step: 0.01, defaultValue: 0.1, neutralValue: 1 },
        // How far past the neighbourhood of the new frame the history may stand and still be believed. Wider keeps more of the
        // detail the frame is too small to hold; narrower follows a change sooner and ghosts less.
        { name: 'u_clip', label: 'History Range', min: 0.75, max: 3, step: 0.05, defaultValue: 1.5, neutralValue: 0.75 },
        // How tightly the new frame's pixels are gathered around the output pixel: higher is sharper and aliases more.
        { name: 'u_sharpness', label: 'Sharpness', min: 0.5, max: 6, step: 0.1, defaultValue: 2, neutralValue: 2 },
        { name: 'u_objectMotion', label: 'Object Motion', min: 0, max: 1, step: 1, defaultValue: 1, neutralValue: 1 },
    ],
});

registerEffect({
    type: 'motionBlur',
    label: 'Motion Blur',
    factory: () => lensEffects.createMotionBlur(),
    // The camera's and the moving meshes' own motion, both from the frame; what is left to set is the exposure.
    uniforms: [
        // The shutter: how much of the distance a pixel moved in a frame the streak covers. 0.5 is a 180 degree shutter.
        { name: 'u_intensity', label: 'Shutter', min: 0, max: 2, step: 0.01, defaultValue: 0.5, neutralValue: 0 },
        // The longest streak as a fraction of the picture, so a cut or a teleport smears a little and not the frame.
        { name: 'u_maxBlur', label: 'Max Blur', min: 0.002, max: 0.25, step: 0.002, defaultValue: 0.05 },
        { name: 'u_objectMotion', label: 'Object Motion', min: 0, max: 1, step: 1, defaultValue: 1, neutralValue: 1 },
    ],
});

registerEffect({
    type: 'filmGrain',
    label: 'Film Grain',
    factory: () => lensEffects.createFilmGrain(),
    inline: () => lensEffects.filmGrainStage(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 0.15, neutralValue: 0 },
        { name: 'u_size', label: 'Grain Size', min: 1, max: 6, step: 0.1, defaultValue: 1.6 },
        // 1 puts the grain in the mid-tones where film has it; 0 spreads it evenly, blacks and whites included.
        { name: 'u_response', label: 'Mid-tone Response', min: 0, max: 1, step: 0.01, defaultValue: 0.8 },
    ],
});

registerEffect({
    type: 'lensFlare',
    label: 'Lens Flare',
    factory: () => lensEffects.createLensFlare(),
    // Extract the light once before sampling the half-size image for ghosts and halos.
    multiPass: [
        { name: 'lensflare_prefilter', factory: () => lensEffects.createLensFlarePrefilter(), scale: 0.5 },
        { name: 'lensflare_flare', factory: () => lensEffects.createLensFlare(true), scale: 0.5, minScale: 0.125 },
        { name: 'lensflare_composite', factory: () => lensEffects.createLensFlareComposite() },
    ],
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 4, step: 0.01, defaultValue: 0.4, volumeBlend: 'strength' },
        // Only what is brighter than this (in the picture's own units, HDR included) throws a flare.
        { name: 'u_threshold', label: 'Threshold', min: 0, max: 8, step: 0.05, defaultValue: 1.2, volumeBlend: 'setting' },
        { name: 'u_ghosts', label: 'Ghosts', min: 1, max: 8, step: 1, defaultValue: 5, volumeBlend: 'setting' },
        { name: 'u_dispersal', label: 'Dispersal', min: 0.05, max: 1, step: 0.01, defaultValue: 0.35, volumeBlend: 'setting' },
        { name: 'u_haloWidth', label: 'Halo Width', min: 0, max: 1, step: 0.01, defaultValue: 0.45, volumeBlend: 'setting' },
        { name: 'u_chromatic', label: 'Colour Fringe', min: 0, max: 0.05, step: 0.001, defaultValue: 0.012, volumeBlend: 'setting' },
    ],
    colors: [
        { name: 'u_tint', label: 'Tint', defaultValue: { r: 1, g: 0.85, b: 0.7, a: 1 }, volumeBlend: 'setting' },
    ],
});

registerEffect({
    type: 'agx',
    label: 'AgX',
    factory: () => postProcessEffects.createAgx(),
    uniforms: [
        // The look: 1 is AgX Base, 1.2 is the Medium High Contrast look Blender offers.
        { name: 'u_contrast', label: 'Contrast (Look)', min: 0.5, max: 2, step: 0.01, defaultValue: 1, neutralValue: 1 },
    ],
    builtinTextures: {
        u_lut: () => postProcessEffects.agxLut(),
        u_lookHigh: () => postProcessEffects.agxLookHigh(),
        u_lookLow: () => postProcessEffects.agxLookLow(),
    },
});

registerEffect({
    type: 'lutGrade',
    label: 'LUT Grade',
    factory: () => postProcessEffects.createLutGrade(),
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
    textures: [
        { name: 'u_lut', label: 'LUT (1024x32, 32 slices)' },
    ],
});

// A LUT or palette grade applied to the display-encoded image, after the output transform: for looks authored
// against the final picture and pixel art that must keep its palette.
registerEffect({
    type: 'palette',
    label: 'Palette',
    factory: () => postProcessEffects.createPalette(),
    uniforms: [
        { name: 'u_strength', label: 'Strength', min: 0, max: 1, step: 0.01, defaultValue: 1, neutralValue: 0 },
        // How far the choice is spread between neighbouring colours, and the size in device pixels of one cell of the dither (match the art's pixel size).
        { name: 'u_dither', label: 'Dither', min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
        { name: 'u_ditherScale', label: 'Dither Scale', min: 1, max: 16, step: 1, defaultValue: 1 },
    ],
    textures: [
        { name: 'u_palette', label: 'Palette (N x 1 image, one colour a pixel, up to 64)' },
    ],
});

registerEffect({
    type: 'displayLut',
    label: 'Display LUT',
    stage: 'output',
    uniforms: [
        { name: 'u_intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
    textures: [
        { name: 'u_lut', label: 'LUT (1024x32, 32 slices, as the display shows it)' },
    ],
});

const CATEGORIES: Record<EffectCategory, string[]> = {
    lens: ['bloom', 'depthOfField', 'motionBlur', 'lensFlare', 'filmGrain', 'chromaticAberration', 'lensDistortion', 'vignette', 'sharpen'],
    color: ['tonemap', 'agx', 'colorGrade', 'highlightCompression', 'lutGrade', 'displayLut', 'autoExposure', 'localExposure', 'grayscale'],
    light: ['ssao', 'gtao', 'ssgi', 'ssr', 'voxelGI', 'dynamicGI', 'contactShadows', 'lightShafts', 'subsurface'],
    atmosphere: ['mist2d', 'rain2d', 'fog2d', 'distanceFog', 'heightFog', 'froxelFog', 'skyAtmosphere', 'starfield', 'rain', 'snowCover'],
    aa: ['fxaa', 'taa', 'tsr'],
    stylize: ['blur', 'pixelate', 'palette', 'outline', 'depthOutline', 'edgeOutline'],
};
for (const [category, types] of Object.entries(CATEGORIES) as [EffectCategory, string[]][]) {
    for (const type of types) {
        const def = effectRegistry.get(type);
        if (def) def.category = category;
    }
}

const QUALITY_GROUPS: Partial<Record<QualitySettingGroup, string[]>> = {
    globalIllumination: ['ssao', 'gtao', 'ssgi', 'voxelGI', 'dynamicGI', 'contactShadows'],
    reflections: ['ssr'],
    sky: ['skyAtmosphere', 'starfield', 'distanceFog', 'heightFog', 'mist2d', 'lightShafts', 'rain', 'rain2d', 'snowCover'],
};
for (const [group, types] of Object.entries(QUALITY_GROUPS) as [QualitySettingGroup, string[]][]) {
    for (const type of types) {
        const def = effectRegistry.get(type);
        if (def) def.qualityGroup = group;
    }
}

const CHINESE_LABELS: Record<string, string> = {
    blur: '模糊', bloom: '泛光', vignette: '暗角', grayscale: '灰度', colorGrade: '调色', chromaticAberration: '色差',
    highlightCompression: '高光压缩',
    tonemap: '色调映射（ACES）', fxaa: 'FXAA 抗锯齿', lensDistortion: '镜头畸变', pixelate: '像素化', outline: '描边',
    depthOutline: '深度描边', edgeOutline: '边缘描边', mist2d: '2D 薄雾', rain2d: '2D 雨', fog2d: '2D 战争迷雾',
    distanceFog: '距离雾', starfield: '星空', skyAtmosphere: '天空大气', voxelGI: '体素 GI', dynamicGI: '动态 GI',
    sharpen: '锐化', heightFog: '高度雾', ssgi: '屏幕空间 GI', contactShadows: '接触阴影', lightShafts: '光束',
    autoExposure: '自动曝光', localExposure: '局部曝光', depthOfField: '景深', rain: '雨', snowCover: '积雪', ssao: '环境光遮蔽',
    subsurface: '次表面散射', gtao: '环境光遮蔽（GTAO）', ssr: '屏幕空间反射', taa: '时间性抗锯齿', tsr: '时间性放大', motionBlur: '运动模糊',
    filmGrain: '胶片颗粒', lensFlare: '镜头光晕', agx: 'AgX 色调映射', lutGrade: '调色 LUT', palette: '调色板', displayLut: '显示 LUT', froxelFog: '局部灯体积雾',
};
for (const [type, label] of Object.entries(CHINESE_LABELS)) {
    const def = effectRegistry.get(type);
    if (def) def.labelZh = label;
}
