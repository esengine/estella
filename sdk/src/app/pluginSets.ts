// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    pluginSets.ts
 * @brief   Which plugins make up a runtime, in one place.
 *
 *
 * Web (everything), headless (simulation only) and native (everything, over the native core) all take their part
 * of simulation + presentation from here, so a plugin added to one cannot skip the others;
 * `sdk/tests/plugin-sets.test.ts` pins them. Presentation plugins are core-agnostic via `engineApi(app)`.
 */
import type { Plugin } from './app';
import { animationPlugin } from '../animation';
import { audioPlugin } from '../audio';
import { videoPlugin } from '../video';
import { particlePlugin } from '../particle';
import { trailPlugin } from '../trail';
import { springBonePlugin } from '../springbone';
import { meshRendererPlugin } from '../render/meshRenderer';
import { staticBatchPlugin } from '../render/staticBatchPlugin';
import { compositeBatchPlugin } from '../render/compositeBatchPlugin';
import { impostorPlugin } from '../render/impostor';
import { textureStreamingPlugin } from '../render/textureStreaming';
import { postProcessPlugin } from '../postprocess';
import { timerPlugin } from '../ecs/timer';
import { velocityPlugin } from '../velocity';
import { lifecyclePlugin } from '../ecs/lifecycle';
import { eventBindingPlugin } from '../eventBinding';
import { servicesPlugin } from '../services';
import { diagnosticsPlugin } from '../diagnostics';

/**
 * The simulation, what an authoritative server runs. Audio and services degrade on a host without them.
 * Diagnostics comes first so a plugin that fails while building is recorded; it sends nothing until a game
 * installs a sink.
 */
export const simulationBasePlugins = (): Plugin[] => [
    diagnosticsPlugin,
    timerPlugin, velocityPlugin, lifecyclePlugin, audioPlugin,
    eventBindingPlugin,
    servicesPlugin,
];

/** What exists to be seen. Every entry drives the engine through `engineApi`. */
export const presentationBasePlugins = (): Plugin[] => [
    animationPlugin, videoPlugin, particlePlugin, trailPlugin, springBonePlugin, meshRendererPlugin, staticBatchPlugin, compositeBatchPlugin, impostorPlugin, textureStreamingPlugin,
    postProcessPlugin,
];

/**
 * Build order by plugin name. It decides resource insertion and per-schedule system order, and plugins arrive
 * from base sets and `entryPlugins()`, so it is declared rather than positional.
 */
export const PLUGIN_BUILD_ORDER: readonly string[] = [
    'Diagnostics', 'timer', 'velocity', 'lifecycle', 'animation', 'skeletalAnimation', 'audio', 'video',
    'importedScene', 'particle', 'trail', 'springBone', 'meshRenderer', 'staticBatch', 'compositeBatch', 'impostor', 'textureStreaming', 'terrain', 'voxel', 'foliage', 'groom', 'splat', 'spline', 'water', 'floating', 'underwater', 'tilemap', 'postProcess', 'timeline',
    'gameplay',
    'perception', 'fsm', 'bt', 'scriptGraph', 'nav', 'eventBinding', 'replication',
    'services',
];

/** `plugins` in {@link PLUGIN_BUILD_ORDER}; unlisted names go last, keeping their relative order. */
export function inBuildOrder(plugins: readonly Plugin[]): Plugin[] {
    const rank = (p: Plugin): number => {
        const i = p.name === undefined ? -1 : PLUGIN_BUILD_ORDER.indexOf(p.name);
        return i < 0 ? PLUGIN_BUILD_ORDER.length : i;
    };
    return plugins.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(({ p }) => p);
}

/** The full web stack, listed explicitly rather than concatenated because build order matters. */
export const webBasePlugins = (): Plugin[] => [
    diagnosticsPlugin,
    timerPlugin, velocityPlugin, lifecyclePlugin, animationPlugin, audioPlugin, videoPlugin,
    particlePlugin, trailPlugin, springBonePlugin, meshRendererPlugin, staticBatchPlugin, compositeBatchPlugin, impostorPlugin, textureStreamingPlugin, postProcessPlugin,
    eventBindingPlugin,
    servicesPlugin,
];
