// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { QualitySetting } from './types';

export const MOST_WATER_WAVES = 8;
export const MOST_WATER_SHAFT_STEPS = 24;
export const MOST_WATER_REFLECTION_STEPS = 20;
export const MOST_WATER_CAUSTIC_LAYERS = 3;

export const WATER_SETTINGS = [
    {
        key: 'waterWaves',
        type: 'number',
        defaults: { low: 3, medium: 5, high: 8 },
        min: 1, max: MOST_WATER_WAVES, step: 1, integer: true,
        group: 'water',
        preference: false,
        label: { en: 'Water waves', zh: '水体波数' },
        description: {
            en: 'How many of the water\'s eight waves are summed, longest first: in the geometry, the shading, and what Waters.sample answers.',
            zh: '水的八道波里从最长的起累加几道：几何、着色以及 Waters.sample 的回答都按它。',
        },
    },
    {
        key: 'waterRippleCells',
        type: 'number',
        defaults: { low: 32, medium: 64, high: 128 },
        min: 0, max: 256, step: 8, integer: true,
        group: 'water',
        preference: false,
        label: { en: 'Water ripple cells', zh: '水体涟漪格数' },
        description: {
            en: 'The most cells along a side of a body\'s ripple grid; a body\'s own Ripples is held to it. 0 keeps none.',
            zh: '水体涟漪网格每边最多多少格；水体自己的 Ripples 会被限制到它。0 表示不保留。',
        },
    },
    {
        key: 'waterDisplacement',
        type: 'boolean',
        defaults: { low: false, medium: true, high: true },
        group: 'water',
        preference: false,
        label: { en: 'Water displacement', zh: '水体位移' },
        description: {
            en: 'Off is the lite water: a flat surface whose waves are in the shading only, which code reads as flat. A minigame with no quality policy gets the Low level\'s water.',
            zh: '关闭就是轻量水：平的表面，波浪只在着色里，代码读到的也是平面。没有画质策略的小游戏用低档的水。',
        },
    },
    {
        key: 'waterMirror',
        type: 'boolean',
        defaults: { low: false, medium: true, high: true },
        group: 'water',
        preference: false,
        label: { en: 'Water mirror', zh: '水体镜面' },
        description: {
            en: 'Trace objects in the screen image for water reflections. From below, the surface still reflects light scattered by the water when this is off.',
            zh: '开启后沿屏幕空间追踪物体，计算水面倒影。关闭后，从水下看水面仍可看到水体散射光的反射。',
        },
    },
    {
        key: 'waterCaustics',
        type: 'boolean',
        defaults: { low: false, medium: true, high: true },
        group: 'water',
        preference: false,
        label: { en: 'Water caustics', zh: '水体焦散' },
        description: {
            en: 'Whether the sun\'s web of light is drawn on what lies under the water, and, seen from under it, the light shafts.',
            zh: '阳光的光网是否画在水下的东西上，以及从水下看时的光束。',
        },
    },
    {
        key: 'waterShaftSteps',
        type: 'number',
        defaults: { low: 16, medium: 16, high: MOST_WATER_SHAFT_STEPS },
        min: 1, max: MOST_WATER_SHAFT_STEPS, step: 1, integer: true,
        group: 'water',
        preference: false,
        requires: { waterCaustics: true, postProcess: true },
        uniform: { effects: ['underwater'], name: 'u_shaftSteps' },
        label: { en: 'Underwater light shaft steps', zh: '水下光柱步数' },
        description: {
            en: 'Samples a pixel takes along its ray under the water to gather the sun\'s shafts. Fewer is cheaper and grainier; the steps are jittered per pixel, so the loss shows as noise rather than as bands.',
            zh: '水下每个像素沿视线取多少个样本来累积阳光光柱。越少越省、颗粒感越重；每个像素的步点有抖动，所以损失表现为噪点而不是条带。',
        },
    },
    {
        key: 'waterReflectionSteps',
        type: 'number',
        defaults: { low: 8, medium: 12, high: MOST_WATER_REFLECTION_STEPS },
        min: 1, max: MOST_WATER_REFLECTION_STEPS, step: 1, integer: true,
        group: 'water',
        preference: false,
        requires: { waterMirror: true },
        label: { en: 'Water reflection steps', zh: '水面反射步数' },
        description: {
            en: 'Steps a pixel of the surface takes following its reflected ray through the picture, from above and in its mirror from below. Fewer steps are each longer, so the ray reaches as far as High\'s twenty and finds the same things, less exactly.',
            zh: '水面每个像素沿反射光线在画面里走几步，从上方看的反射和从下方看的镜面都算。步数少时每步更长，光线仍走到和高档 20 步一样远，映出的东西相同，只是没那么准。',
        },
    },
    {
        key: 'waterWavelets',
        type: 'boolean',
        // High only: about 0.5 ms of GPU a frame on an RTX 3060, and a zone's grid takes a few seconds to settle once it has loaded.
        defaults: { low: false, medium: false, high: true },
        group: 'water',
        preference: false,
        label: { en: 'Water wavelets', zh: '水面波小波' },
        description: {
            en: 'Whether the waves near the eye meet what stands in the water: a grid of wave amplitudes by heading and length, stepped on the GPU, that casts the shadow of a rock, gives the swell back off a cliff and lets a beach take it.',
            zh: '视点附近的波浪是否与水中的障碍相互作用：在 GPU 上推进的、按方向和波长记录振幅的网格，让礁石投下波影、崖壁把涌浪反射回来、沙滩把它吸收。',
        },
    },
    {
        key: 'waterNearDistance',
        type: 'number',
        defaults: { low: 32, medium: 64, high: 128 },
        min: 0, max: 4000, step: 8,
        group: 'water',
        preference: false,
        label: { en: 'Water near distance', zh: '水面近处距离' },
        description: {
            en: 'Metres from the eye within which the surface is drawn with everything it has. Past it, whole tiles are drawn by a program without the ripples and the rain\'s rings (they are only ever near) and with fewer reflection steps. 0 draws all of it as near.',
            zh: '离视点多少米以内的水面用完整的着色。超过这个距离的整块水面改用另一个程序：不含涟漪和雨点（它们只在近处），反射步数也更少。0 表示全部按近处画。',
        },
    },
    {
        key: 'waterFarReflectionSteps',
        type: 'number',
        defaults: { low: 4, medium: 6, high: 8 },
        min: 1, max: MOST_WATER_REFLECTION_STEPS, step: 1, integer: true,
        group: 'water',
        preference: false,
        requires: { waterMirror: true },
        label: { en: 'Distant water reflection steps', zh: '远处水面反射步数' },
        description: {
            en: 'Water reflection steps past the water near distance, at most the near ones. The ray still reaches as far, in fewer and longer steps.',
            zh: '超过水面近处距离后的反射步数，不超过近处的步数。光线仍走到同样远，只是步数更少、每步更长。',
        },
    },
    {
        key: 'waterCausticFieldSize',
        type: 'number',
        defaults: { low: 0, medium: 128, high: 256 },
        min: 0, max: 512, step: 64, integer: true,
        group: 'water',
        preference: false,
        requires: { waterCaustics: true },
        label: { en: 'Wave caustic resolution', zh: '波面焦散分辨率' },
        description: {
            en: 'Samples per side of the live wave and opaque receiver maps. Underwater surfaces use refracted light hits; the intervening water uses a coarser volume. Zero uses the procedural approximation.',
            zh: '波面与受光几何每边的采样数。沙底和水中物体按实际折射落点受光，水体内部使用较低分辨率。设为零时使用程序近似。',
        },
    },
    {
        key: 'waterCausticLayers',
        type: 'number',
        defaults: { low: 2, medium: 3, high: MOST_WATER_CAUSTIC_LAYERS },
        min: 1, max: MOST_WATER_CAUSTIC_LAYERS, step: 1, integer: true,
        group: 'water',
        preference: false,
        requires: { waterCaustics: true },
        uniform: { effects: ['underwater'], name: 'u_causticLayers' },
        label: { en: 'Caustic layers', zh: '焦散层数' },
        description: {
            en: 'Number of noise scales used when wave caustic resolution is zero.',
            zh: '波面焦散分辨率设为零时，程序纹样叠加的噪声层数。',
        },
    },
] as const satisfies readonly QualitySetting[];
