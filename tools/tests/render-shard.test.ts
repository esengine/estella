// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, expect, it } from 'vitest';
import { shardScenes } from '../lib/renderShard.mjs';

const scenes = Array.from({ length: 40 }, (_, i) => ({ id: `scene-${String(i).padStart(2, '0')}` }));
/** Every eighth scene is a slow one, which a share by position would give to one runner. */
const seconds = Object.fromEntries(scenes.filter((_, i) => i % 8 === 0).map((s) => [s.id, 100]));

describe('the render shards', () => {
  const shares = [1, 2, 3, 4].map((i) => shardScenes(scenes, i, 4, seconds));

  it('give every scene to exactly one runner, in the order it was listed', () => {
    expect(shares.flat().map((s) => s.id).sort()).toEqual(scenes.map((s) => s.id));
    for (const share of shares) expect(share).toEqual(scenes.filter((s) => share.includes(s)));
  });

  it('spread the slow scenes rather than the positions', () => {
    const load = shares.map((share) => share.reduce((n, s) => n + (seconds[s.id] ?? 3), 0));
    expect(Math.max(...load) - Math.min(...load)).toBeLessThanOrEqual(100);
    expect(shares.map((share) => share.filter((s) => s.id in seconds).length).sort()).toEqual([1, 1, 1, 2]);
  });

  it('deal the same whatever order the scenes are found in', () => {
    const reversed = shardScenes([...scenes].reverse(), 2, 4, seconds);
    expect(reversed.map((s) => s.id).sort()).toEqual(shares[1].map((s) => s.id).sort());
  });
});
