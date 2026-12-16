// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  renderShard.mjs — which scenes one of n runners measures.
 *
 * Scenes cost from one second to several minutes, so a share by position left one runner with twice the work of another.
 * The heaviest go out first, each to the runner with the least so far. The costs are only for balance: a scene that is not
 * listed, or listed wrongly, is still measured by exactly one runner.
 */

/** What a scene without a recorded cost is taken to cost, in seconds: about the median one. */
export const UNRECORDED_SECONDS = 3;

/** The scenes of share `index` (from 1) of `count`, in the order `scenes` has them. */
export function shardScenes(scenes, index, count, seconds = {}) {
  const cost = (scene) => seconds[scene.id] ?? UNRECORDED_SECONDS;
  const load = new Array(count).fill(0);
  const share = new Map();
  // Ties go by id, so every runner deals the same way whatever order it found the scenes in.
  for (const scene of [...scenes].sort((a, b) => cost(b) - cost(a) || a.id.localeCompare(b.id))) {
    const lightest = load.indexOf(Math.min(...load));
    load[lightest] += cost(scene);
    share.set(scene.id, lightest);
  }
  return scenes.filter((scene) => share.get(scene.id) === index - 1);
}
