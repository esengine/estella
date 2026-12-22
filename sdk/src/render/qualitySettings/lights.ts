// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { QualitySetting } from './types';

export const LIGHT_SETTINGS = [
    {
        key: 'lighting',
        type: 'enum',
        options: ['full', 'direct', 'mobile'],
        optionLabels: {
            full: { en: 'Full', zh: '完整' },
            direct: { en: 'Direct', zh: '直接' },
            mobile: { en: 'Mobile', zh: '移动端' },
        },
        defaults: { low: 'mobile', medium: 'direct', high: 'full' },
        group: 'lights',
        preference: false,
        label: { en: '3D lighting', zh: '3D 光照' },
        description: {
            en: 'Full lights a 3D surface with everything the engine has: lights past the sixteen of the light block, soft shadows, hair shadows. Direct keeps the same lighting model with the sixteen lights and hard shadows only, about half the cost of a full-screen lit surface on a phone. Mobile fits a small phone GPU: the sun with a simple shadow and highlight, the other per-pixel lights without shadow or highlight, the sky\'s light and one reflection; no light probes, mirrors or reflection boxes, and sheen and the like are not drawn; a clear coat (water reflects through one) keeps the sky\'s reflection and the sun\'s highlight. On a Mali-G51 it drew a lit floor several times faster than Direct. A material with a light map keeps it. Sprites keep their 2D lighting either way.',
            zh: '完整：3D 表面用上引擎的全部光照，包括光源块十六盏之外的灯、软阴影、头发阴影。直接：同一套光照模型，只用十六盏灯和硬阴影，手机上铺满全屏的受光表面成本约减半。移动端：照顾小显卡的手机，只有太阳带简单阴影和高光，其余逐像素光源只算漫反射，加天空光和一次反射；不用光照探针、镜面和反射盒，绒面等不绘制；清漆（水面靠它反光）保留天空反射和太阳高光。在 Mali-G51 上画受光地面比直接快数倍。带光照贴图的材质照常使用。精灵的 2D 光照都不变。',
        },
    },
    {
        key: 'simpleBakedSurfaces',
        type: 'boolean',
        engine: 'simpleBakedSurfaces',
        defaults: { low: true, medium: false, high: false },
        group: 'lights',
        preference: false,
        label: { en: 'Simple baked surfaces', zh: '烘焙表面简化着色' },
        description: {
            en: 'With the Mobile lighting, a surface whose whole light is in its lightmap (no realtime light reaches it) is drawn as its colour times that light and a plain reflection of the sky, without its normal map. Only for a rough, opaque surface that is no metal and glows, cuts and wets nothing; any other keeps its full shading. On a Mali-G51 phone the full shading of such surfaces was half the frame.',
            zh: '用「移动端」光照时，光照全部在光照贴图里的表面（没有实时灯照到）按“颜色 × 烘焙光 + 简单的天空反射”绘制，不读法线贴图。只用于粗糙、不透明、非金属，且没有自发光、镂空和湿润效果的表面，其他表面仍完整着色。在 Mali-G51 手机上，这类表面的完整着色占了半帧时间。',
        },
    },
    {
        key: 'loopLights',
        type: 'number',
        defaults: { low: 8, medium: 12, high: 16 },
        min: 1, max: 16, step: 1, integer: true,
        group: 'lights',
        preference: false,
        engine: 'loopLights',
        label: { en: 'Per-pixel lights', zh: '逐像素光源数' },
        description: {
            en: 'How many lights every lit pixel works out in turn: the sun and the lights that cast a shadow first, then the brightest. A point or spot light past them that casts no shadow is handed to the screen tiles it reaches when 3D lighting is Full, and is left out when it is Direct. Sixteen is the most the light block holds.',
            zh: '每个受光像素逐盏计算的光源数：太阳和投影的灯排在前面，其余按亮度。超出的点光、聚光如果不投影，3D 光照为完整时交给它照到的屏幕分块去算，为直接时不画。十六是光源块能装的上限。',
        },
    },
    {
        key: 'tiledLights',
        type: 'number',
        defaults: { low: 32, medium: 64, high: 1024 },
        min: 0, max: 1024, step: 1, integer: true,
        group: 'lights',
        preference: false,
        requires: { lighting: 'full' },
        engine: 'tiledLights',
        label: { en: 'Tiled lights', zh: '分块光源数' },
        description: {
            en: 'How many point and spot lights past the per-pixel ones are carried at all. The view is divided across the screen and in depth, and a pixel works out only the lights that reach its part, so the cost is how many of them stand round one place. On WebGPU the GPU sorts them and a frame carries up to 1024; WebGL2 and the mini-game platforms carry up to 96 whatever is set here. Past the limit a frame keeps the lights that matter most to what the camera sees. Only with Full 3D lighting.',
            zh: '逐像素光源之外，最多再带多少盏点光和聚光。画面按屏幕位置和远近分格，每个像素只计算照得到它那一格的灯，成本取决于同一处叠了几盏。WebGPU 上由显卡分格，一帧最多 1024 盏；WebGL2 和小游戏平台最多 96 盏，设得更大也一样。超过上限时，保留对当前画面影响最大的灯。只在 3D 光照为完整时起作用。',
        },
    },
] as const satisfies readonly QualitySetting[];
