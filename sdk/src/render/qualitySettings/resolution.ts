// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { QualitySetting } from './types';

export const RESOLUTION_SETTINGS = [
    {
        key: 'renderScale',
        type: 'number',
        defaults: { low: 0.75, medium: 1, high: 1 },
        min: 0.25, max: 1, step: 0.05,
        group: 'resolution',
        preference: false,
        label: { en: 'Render scale', zh: '渲染比例' },
        description: {
            en: 'The share of the screen\'s resolution the 3D scene is drawn at, on a side; the picture is scaled up to the screen. With dynamic resolution this is where the scale starts and the most it comes back to.',
            zh: '3D 场景按屏幕分辨率的多少比例绘制（按边长），再放大到屏幕。开了动态分辨率时，这是起始比例，也是回升的上限。',
        },
    },
    {
        key: 'sharpUpscale',
        type: 'boolean',
        engine: 'sharpUpscale',
        defaults: { low: false, medium: true, high: true },
        group: 'resolution',
        preference: false,
        label: { en: 'Sharp upscale', zh: '锐化放大' },
        description: {
            en: 'When the scene is drawn below the screen\'s resolution, scale it up with a sharpening filter (Catmull-Rom, nine texture reads a screen pixel) instead of one bilinear read, which is softer. On a Mali-G51 phone the sharp filter cost 15 ms a frame at 2400x1080; a small GPU does better without it.',
            zh: '场景按低于屏幕的分辨率绘制时，放大到屏幕用锐化滤波（Catmull-Rom，每个屏幕像素读 9 次贴图），关掉则只读 1 次双线性，画面略软。在 Mali-G51 手机上 2400x1080 时锐化滤波每帧要 15 毫秒，小显卡关掉更划算。',
        },
    },
    {
        key: 'minRenderScale',
        type: 'number',
        defaults: { low: 0.5, medium: 0.65, high: 0.75 },
        min: 0.25, max: 1, step: 0.05,
        group: 'resolution',
        preference: false,
        label: { en: 'Min render scale', zh: '最小渲染比例' },
        description: {
            en: 'The lowest dynamic resolution may take the render scale to while frames are late. Never above the render scale.',
            zh: '帧来不及时，动态分辨率最多把渲染比例降到多少。不会高于渲染比例。',
        },
    },
    {
        key: 'antialiasing',
        type: 'enum',
        options: ['msaa', 'temporal'],
        optionLabels: {
            msaa: { en: 'MSAA', zh: 'MSAA' },
            temporal: { en: 'Temporal', zh: '时间性' },
        },
        defaults: { low: 'msaa', medium: 'temporal', high: 'msaa' },
        group: 'resolution',
        preference: false,
        label: { en: 'Anti-aliasing', zh: '抗锯齿方式' },
        description: {
            en: 'MSAA multisamples the scene target. Temporal draws at one sample and lets the TAA pass smooth from the frames before: far cheaper at 1080p, somewhat softer, and surfaces that move without a motion vector (water) smear a little while the camera moves. Temporal needs a post-process volume on the camera.',
            zh: 'MSAA 对场景目标多重采样。时间性按 1 个采样绘制，由 TAA 通道用之前的帧来平滑：1080p 下便宜得多，画面略软，没有运动向量的表面（水）在相机移动时会有轻微拖影。时间性需要相机上有后处理体积。',
        },
    },
    {
        key: 'msaaSamples',
        type: 'choice',
        options: [1, 2, 4, 8],
        optionLabels: {
            1: { en: 'Off', zh: '关闭' },
            2: { en: '2x', zh: '2x' },
            4: { en: '4x', zh: '4x' },
            8: { en: '8x', zh: '8x' },
        },
        defaults: { low: 1, medium: 2, high: 4 },
        group: 'resolution',
        preference: false,
        requires: { antialiasing: 'msaa' },
        label: { en: 'MSAA', zh: '多重采样 (MSAA)' },
        description: {
            en: 'Samples a pixel of the scene target takes when the level smooths edges with MSAA. Each step costs memory and fill; under temporal anti-aliasing the scene is drawn at one sample whatever this says.',
            zh: '档位用 MSAA 抗锯齿时，场景目标每个像素的采样数。每多一级都多占显存和填充；用时间性抗锯齿时，不管这里写多少都按 1 个采样绘制。',
        },
    },
    {
        key: 'cutoutMipSharpen',
        type: 'number',
        defaults: { low: 1, medium: 1, high: 1 },
        min: 0, max: 2, step: 0.25,
        group: 'resolution',
        preference: false,
        requires: { antialiasing: 'temporal' },
        engine: 'cutoutMipSharpen',
        label: { en: 'Cut-out sharpening', zh: '镂空贴图锐化' },
        description: {
            en: 'Under temporal anti-aliasing, how many mip levels sharper a cut-out samples its picture. It keeps distant foliage and fences from thinning away; higher holds more of them and flickers more. 0 samples as usual.',
            zh: '时间性抗锯齿下，镂空材质采样贴图时向更清晰的缩小层级偏几级。让远处的树叶和栅栏不至于稀掉；数值越高保留越多，闪烁也越明显。0 为正常采样。',
        },
    },
] as const satisfies readonly QualitySetting[];
