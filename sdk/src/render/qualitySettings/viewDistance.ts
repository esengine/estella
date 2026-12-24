// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { QualitySetting } from './types';

export const VIEW_DISTANCE_SETTINGS = [
    {
        key: 'depthPrepass',
        type: 'boolean',
        defaults: { low: true, medium: true, high: true },
        group: 'viewDistance',
        preference: false,
        label: { en: 'Depth pre-pass', zh: '深度预通道' },
        description: {
            en: 'Draw the opaque scene twice, depth alone first, so each pixel is shaded once for the surface in front. It pays where surfaces overlap (a wood, a crowd of foliage, a room of pillars). A phone GPU that drops hidden fragments itself does so only for shaders without a discard, and a cut-out or near-faded material keeps one: on a Mali-G51 it made the candlelit Rose Abbey example 14% faster and cost a three-object scene nothing.',
            zh: '不透明场景画两遍，先只画深度，让每个像素只为最前面的表面着色一次。表面大量重叠（树林、成片植被、满屋柱子）时划算。手机 GPU 自己丢弃被遮挡的像素，只对不含 discard 的着色器有效，而镂空或近处淡出的材质必须带 discard：在 Mali-G51 上，它让烛光的 Rose Abbey 示例快了 14%，三个物体的小场景则没有额外开销。',
        },
    },
    {
        key: 'drawCallBudget',
        type: 'number',
        defaults: { low: 150, medium: 400, high: 1500 },
        min: 1, max: 100000, step: 10, integer: true,
        group: 'viewDistance',
        preference: false,
        label: { en: 'Draw call budget', zh: 'Draw call 预算' },
        description: {
            en: 'The most draws a frame at this level should ask of the GPU, every pass counted (shadows, prepass, reflections, post-processing). Nothing is held back to meet it: the Profiler and the stats overlay show a frame over it.',
            zh: '这一档每帧最多应向 GPU 发出的 draw 数，所有 pass 都算（阴影、预深度、反射、后处理）。不会为了达标而少画：Profiler 和统计浮层会标出超出的帧。',
        },
    },
    {
        key: 'lodDistanceScale',
        type: 'number',
        defaults: { low: 0.6, medium: 0.8, high: 1 },
        min: 0.25, max: 2, step: 0.05,
        group: 'viewDistance',
        preference: false,
        label: { en: 'LOD distance scale', zh: 'LOD 距离倍率' },
        description: {
            en: 'Multiplies the distances at which every LOD Group hands over to its next level and stops being drawn, and the one where an impostor card stands in. At 0.6 a model changes to its cheaper mesh at 60% of the distance its group was authored for.',
            zh: '所有 LOD Group 切到下一级和不再绘制的距离、替身卡片接手的距离，都乘以它。0.6 时，模型在作者设定距离的 60% 处就换成更省的网格。',
        },
    },
    {
        key: 'occlusionGridSize',
        type: 'choice',
        options: [16, 32, 64],
        defaults: { low: 64, medium: 64, high: 64 },
        group: 'viewDistance',
        preference: false,
        label: { en: 'Occlusion grid', zh: '遮挡剔除栅格' },
        description: {
            en: 'Texels a side of the grid the declared occluders are drawn into on the CPU, which every object is then tested against. A coarser grid costs less to fill and hides less: an occluder has to cover a whole texel to hide what is behind it.',
            zh: '声明的遮挡体在 CPU 上画进的栅格每边多少格，之后每个物体都拿它来测试。栅格越粗填得越省，挡住的也越少：遮挡体要盖满整格才能挡住后面的东西。',
        },
    },
    {
        key: 'depthOcclusion',
        type: 'boolean',
        engine: 'depthOcclusion',
        defaults: { low: true, medium: true, high: true },
        group: 'viewDistance',
        preference: false,
        requires: { postProcess: true },
        label: { en: 'Occlusion from the drawn frame', zh: '用已画帧做遮挡剔除' },
        description: {
            en: 'WebGPU and native builds. Also hide what stands behind whatever a 3D view drew a frame or two before: its depth is read back as a 64-texel grid (without waiting for it) and added to the occlusion grid beside the declared occluders. No authoring needed, and an object it hides is neither collected nor drawn. What moves never hides anything through it, and near parts of it are used only while the camera keeps still. WebGL2 reads back only by waiting a GPU frame, so there it stays off.',
            zh: '仅 WebGPU 与原生构建。把 3D 视图前一两帧画出来的东西也当遮挡体：它的深度以 64 格的栅格回读（不等待），和声明的遮挡体一起加入遮挡栅格。不需要摆遮挡体，被挡住的物体不收集也不绘制。会动的物体不会通过它挡住别的东西，近处的部分只在相机静止时才用。WebGL2 回读要等一整个 GPU 帧，所以那里不启用。',
        },
    },
    {
        key: 'gpuPlacementInstances',
        type: 'number',
        engine: 'gpuPlacementInstances',
        defaults: { low: 4096, medium: 4096, high: 4096 },
        min: 0, max: 1048576, step: 1, integer: true,
        group: 'viewDistance',
        preference: false,
        label: { en: 'Placed instances before the GPU chooses', zh: '多少个摆放实例起由 GPU 挑选' },
        description: {
            en: 'WebGPU only. Which of the placed instances (plants, scattered rocks: MeshInstances) and of the meshes that stand still a camera and the shadow maps of its sun draw, and at which level, is chosen by a compute pass once there are at least this many to choose among, counted for the camera and for the shadow maps apart. What stands behind something nearer is left out one by one. Their records stay on the GPU, so a moving camera costs the CPU by the set and not by the plant. Below it the CPU chooses, which is quicker for few. 0 always leaves it to the CPU. The picture is the same either way. The CPU chooses for the shadow maps of lamps, which seldom change, and for WebGL2, which has no compute.',
            zh: '仅 WebGPU。相机或它的太阳阴影图要在至少这么多个摆放的实例（植物、散落的石头，即 MeshInstances）和静止的网格里挑选时，画哪些、各用哪一级网格，由一次计算通道来定，相机和阴影图分开计数。被更近的东西完全挡住的会逐个略过。它们的数据常驻 GPU，镜头移动时 CPU 只按集合花时间，不按株。少于这个数由 CPU 挑选，数量少时更快。0 表示始终由 CPU 挑选。两种方式画面相同。灯具的阴影图很少变化，仍由 CPU 挑选；WebGL2 没有计算着色器，也由 CPU 挑选。',
        },
    },
    {
        key: 'batchScanFrames',
        type: 'number',
        defaults: { low: 60, medium: 30, high: 30 },
        min: 1, max: 600, step: 1, integer: true,
        group: 'viewDistance',
        preference: false,
        label: { en: 'Batch scan interval (frames)', zh: '合批扫描间隔（帧）' },
        description: {
            en: 'Frames between looks at a merged model, and at a static batch, for parts that moved or went away. Longer spends less of the CPU on a still scene and notices a change later; refresh() looks at once.',
            zh: '每隔多少帧检查一次合并模型和静态合批里有没有部件移动或消失。间隔越长，静止场景占用的 CPU 越少，发现变化也越晚；refresh() 会立即检查。',
        },
    },
] as const satisfies readonly QualitySetting[];
