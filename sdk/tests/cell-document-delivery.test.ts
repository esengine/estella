// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A scene the loader was handed is not fetched again.
 *
 * `createRuntimeSceneConfig` takes a document OR a path, and the streamed cells
 * a package boots are registered with the path. That the document wins is what
 * lets a cell be delivered from somewhere other than a file — so it is pinned
 * from both sides, or the branch could be removed and only a build would notice.
 */
import { describe, it, expect, vi } from 'vitest';
import { App } from '../src/app/app';
import { EmbeddedBackend } from '../src/asset/Backend';
import { createRuntimeSceneConfig, loadRuntimeScene, prepareRuntimeScene } from '../src/runtime/runtimeLoader';
import type { SceneData } from '../src/scene/scene';
import { connectFakeCpp } from './helpers/fakeEngine';
import { reservePromise } from '../src/util/reservePromise';
import { Assets as AssetsResource } from '../src/asset/AssetPlugin';
import { SceneManagerState } from '../src/scene/sceneManager';
import { WorldStreamer } from '../src/residency/WorldStreamer';
import { log } from '../src/util/logger';

const FETCHED = 'the loader reached for the path';

const doc: SceneData = { version: '1.0', name: 'cell_0_0', entities: [] };

async function runtimeThatRefusesToFetch() {
  const app = App.new(), backend = new EmbeddedBackend({});
  const fetchText = vi.spyOn(backend, 'fetchText').mockRejectedValue(new Error(FETCHED));
  const options = { app, module: null, source: { backend, decodePixels: async () => { throw new Error('unexpected image'); } } };
  await loadRuntimeScene({ ...options, sceneData: { ...doc, name: 'entry' } });
  return { app, options, fetchText };
}

describe('a registered scene with a document', () => {
  it('never asks the backend for its path', async () => {
    const { app, fetchText, options } = await runtimeThatRefusesToFetch();
    const config = createRuntimeSceneConfig('cell_0_0', doc, options, 'world/cell_0_0.json');
    try {
      await config.prepare!();
      expect(fetchText).not.toHaveBeenCalled();
    } finally { config.discardPrepared!(); app.quit(); }
  });

  it('does ask when it was given only a path, so the case above is a choice', async () => {
    const { app, fetchText, options } = await runtimeThatRefusesToFetch();
    const config = createRuntimeSceneConfig('cell_0_0', undefined, options, 'world/cell_0_0.json');
    try {
      await expect(config.prepare!()).rejects.toThrow(FETCHED);
      expect(fetchText).toHaveBeenCalledWith('world/cell_0_0.json');
    } finally { app.quit(); }
  });

  it('says so when it was given neither, rather than bringing up an empty scene', async () => {
    const { app, options } = await runtimeThatRefusesToFetch();
    try {
      await expect(createRuntimeSceneConfig('cell_0_0', undefined, options).prepare!()).rejects.toThrow(/neither data nor path/);
    } finally { app.quit(); }
  });

  it('prepares a scene read from a file with a UTF-8 BOM', async () => {
    const { app, options, fetchText } = await runtimeThatRefusesToFetch();
    fetchText.mockResolvedValueOnce(`\uFEFF${JSON.stringify(doc)}`);
    const config = createRuntimeSceneConfig(doc.name, undefined, options, 'world/cell_0_0.json');
    try {
      await config.prepare!();
      expect(fetchText).toHaveBeenCalledWith('world/cell_0_0.json');
    } finally { config.discardPrepared!(); app.quit(); }
  });
});

it('rejects discarded scene preparation while its document fetch is pending', async () => {
  const { app, options, fetchText } = await runtimeThatRefusesToFetch();
  const fetched = reservePromise<string>();
  fetchText.mockReturnValueOnce(fetched.promise);
  const config = createRuntimeSceneConfig(doc.name, undefined, options, 'world/cell_0_0.json');
  const phase = vi.fn();
  config.onPhase = phase;
  const settled = vi.fn();
  const pending = config.prepare!().then(() => settled('prepared'), error => settled(error.name));
  try {
    await vi.waitFor(() => expect(fetchText).toHaveBeenCalledTimes(1));
    config.discardPrepared!();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('SceneLoadCancelled'));
    expect(phase).not.toHaveBeenCalled();
  } finally {
    fetched.resolve(JSON.stringify(doc));
    await pending;
    app.quit();
  }
});

it('lets the next demanded cell prepare while an obsolete document fetch is still pending', async () => {
  const { app, options, fetchText } = await runtimeThatRefusesToFetch();
  const pending = reservePromise<string>();
  const cells = [0, 3].map(x => ({
    name: `cell_${x}_0`, path: `world/cell_${x}_0.json`, x, z: 0,
    minX: x * 100, maxX: (x + 1) * 100, minZ: 0, maxZ: 100, entityCount: 0, rootCount: 0,
  }));
  const [first, next] = cells;
  fetchText.mockImplementation(path => path === first.path ? pending.promise : Promise.resolve(JSON.stringify({ ...doc, name: next.name })));
  const scenes = new SceneManagerState(app);
  const streamer = new WorldStreamer(scenes);
  streamer.setPolicy({ maxLoadingCells: 1, slowStreaming: 'budget' });
  const focus = (x: number) => [{ x, z: 50, loadRadius: 60, unloadRadius: 60, prefetchRadius: 60 }];
  try {
    await streamer.loadManifest({ version: 1, scene: 'main', cellSize: 100, persistentRefs: [], cells },
      cell => createRuntimeSceneConfig(cell.name, undefined, options, cell.path));
    streamer.update(focus(50));
    await vi.waitFor(() => expect(fetchText).toHaveBeenCalledWith(first.path));
    streamer.update(focus(270));
    await vi.waitFor(() => expect(streamer.residencyOf(next.name)).toBe('resident'));
    expect(streamer.residencyOf(first.name)).toBe('unloaded');
    expect(streamer.status()).toMatchObject({ cancelCount: 1, loadCount: 1 });
    pending.resolve(JSON.stringify(doc));
    await pending.promise;
    expect(scenes.isLoaded(first.name)).toBe(false);
    expect(scenes.isLoaded(next.name)).toBe(true);
  } finally {
    pending.resolve(JSON.stringify(doc));
    await streamer.clear();
    app.quit();
  }
});

it.each([false, true])('releases late prefab receipts after custom preparation is discarded, cleanup failure %s', async failCleanup => {
  const { app, options } = await runtimeThatRefusesToFetch();
  const assets = app.getResource(AssetsResource);
  const readStarted = reservePromise<void>(), slow = reservePromise<void>(), callbackFinished = reservePromise<void>();
  const cleanupError = new Error('late prefab cleanup failed');
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
  const unload = vi.fn((entry: { path: string }) => {
    if (failCleanup && entry.path === 'slow.esprefab') throw cleanupError;
  });
  const load = vi.fn(async (path: string) => {
    if (path === 'slow.esprefab') { readStarted.resolve(); await slow.promise; }
    return { path, data: { version: '2', name: path, rootEntityId: 'root', entities: [] } };
  });
  assets.register({ type: 'prefab', extensions: [], load, unload });
  const install = vi.fn();
  const config = createRuntimeSceneConfig(doc.name, doc, {
    ...options,
    async prepareDocument(data, _check, publish, readPrefab) {
      publish(install);
      try {
        await readPrefab('first.esprefab');
        await readPrefab('slow.esprefab');
        return data;
      } finally { callbackFinished.resolve(); }
    },
  });
  const cancelled = expect(config.prepare!()).rejects.toThrow(/cancelled/i);
  try {
    await readStarted.promise;
    config.discardPrepared!();
    await cancelled;
    expect(unload.mock.calls.map(([entry]) => entry.path)).toEqual(['first.esprefab']);
    slow.resolve();
    await callbackFinished.promise;
    expect(unload.mock.calls.map(([entry]) => entry.path)).toEqual(['first.esprefab', 'slow.esprefab']);
    expect(assets.sizes().refRows).toBe(0);
    expect(install).not.toHaveBeenCalled();
    if (failCleanup) expect(warn).toHaveBeenCalledWith('scene', 'Temporary scene asset cleanup failed', cleanupError);
  } finally {
    slow.resolve();
    await cancelled;
    warn.mockRestore();
    app.quit();
  }
});

it('rejects preparation on core disconnect while the next frame budget is pending', async () => {
  const { app, options } = await runtimeThatRefusesToFetch();
  connectFakeCpp(app.world);
  const turn = reservePromise<void>();
  const gate = vi.fn(() => turn.promise);
  const settled = vi.fn();
  const phases = vi.fn();
  const pending = prepareRuntimeScene({ ...options, sceneData: doc, gate, onPhase: phases })
    .then(() => settled('prepared'), error => settled(error.name));
  try {
    await vi.waitFor(() => expect(gate).toHaveBeenCalledTimes(1));
    app.world.disconnectCpp();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('SceneLoadCancelled'));
    expect(phases.mock.calls.map(([phase]) => phase)).toEqual(['migrate']);
  } finally {
    turn.resolve();
    await pending;
    app.quit();
  }
  expect(gate).toHaveBeenCalledTimes(1);
});
