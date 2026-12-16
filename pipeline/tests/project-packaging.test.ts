// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
import { parseManifest, resolveOrientation, orientationFromDesignResolution } from '../src/project/format';

describe('parseManifest — packaging', () => {
  it('uses the same spelling for a scene path in startup settings and exclusions', () => {
    const manifest = parseManifest({
      name: 'X', defaultScene: 'assets\\demo\\..\\scenes\\Main.esscene',
      packaging: {
        excludeScenes: ['assets/scenes/tmp/../Sandbox.esscene', './assets/scenes/Sandbox.esscene'],
        profiles: { QA: { platform: 'web', excludeScenes: ['assets\\scenes\\temp\\..\\Main.esscene'] } },
      },
    });
    expect(manifest.defaultScene).toBe('assets/scenes/Main.esscene');
    expect(manifest.packaging?.excludeScenes).toEqual(['assets/scenes/Sandbox.esscene']);
    expect(manifest.packaging?.profiles?.QA.excludeScenes).toEqual(['assets/scenes/Main.esscene']);
  });

  it('parses a valid packaging section', () => {
    const m = parseManifest({
      name: 'X',
      packaging: {
        platform: 'wechat', config: 'shipping', sourceMaps: false, openFolder: true,
        outDir: { wechat: 'out/wx', web: 'out/web' },
      },
    });
    expect(m.packaging).toEqual({
      platform: 'wechat', config: 'shipping', sourceMaps: false, openFolder: true,
      outDir: { wechat: 'out/wx', web: 'out/web' },
    });
  });

  it('drops invalid config + non-string outDir entries', () => {
    const m = parseManifest({
      name: 'X',
      packaging: { config: 'debug', sourceMaps: 'yes', outDir: { web: 'ok', desktop: 123 } },
    });
    expect(m.packaging).toEqual({ outDir: { web: 'ok' } });
  });

  // The platform id is OPEN: a project can define its own target in
  // .esengine/platforms/, so the manifest parser cannot tell an unknown id from
  // a bad one. It keeps any non-empty string and drops everything else.
  it('keeps an unknown platform id (a project may define one) but drops non-strings', () => {
    expect(parseManifest({ name: 'X', packaging: { platform: 'acme-play' } }).packaging?.platform).toBe('acme-play');
    // An id an older editor wrote migrates to what this one spells: 'native' was
    // one row for both mobile targets, and reopens on the one that builds anywhere.
    expect(parseManifest({ name: 'X', packaging: { platform: 'native' } }).packaging?.platform).toBe('android');
    expect(parseManifest({ name: 'X', packaging: { platform: '' } }).packaging).toBeUndefined();
    expect(parseManifest({ name: 'X', packaging: { platform: 7 } }).packaging).toBeUndefined();
  });

  it('keeps per-platform output dirs for project-defined platforms', () => {
    const m = parseManifest({ name: 'X', packaging: { outDir: { 'acme-play': 'dist-acme', android: 'dist-android' } } });
    expect(m.packaging?.outDir).toEqual({ 'acme-play': 'dist-acme', android: 'dist-android' });
  });

  // The size budget round-trips, keyed like outDir. Caught on a real export: the
  // dialog wrote it to the manifest and the parser — which is a whitelist —
  // dropped it on the way back, so the build was still judged by the platform's
  // limit and the field looked like it did nothing.
  it('parses per-platform size budgets, migrating legacy platform ids', () => {
    const m = parseManifest({
      name: 'X',
      packaging: { sizeBudget: { wechat: 2097152, native: 40 * 1024 * 1024, 'acme-play': 5000 } },
    });
    expect(m.packaging?.sizeBudget).toEqual({
      wechat: 2097152, android: 40 * 1024 * 1024, 'acme-play': 5000,
    });
  });

  it('drops size budgets that could not be judged against', () => {
    // A zero would read as "every build is infinitely over"; absence means the
    // target keeps its own limit, which is the honest state for a bad value.
    const m = parseManifest({
      name: 'X',
      packaging: { sizeBudget: { web: 0, wechat: -1, desktop: 'big', ios: Number.NaN, android: 10 } },
    });
    expect(m.packaging?.sizeBudget).toEqual({ android: 10 });
    expect(parseManifest({ name: 'X', packaging: { sizeBudget: { web: 0 } } }).packaging?.sizeBudget)
      .toBeUndefined();
  });

  it('keeps what an Android export produces', () => {
    const m = parseManifest({ name: 'X', packaging: { platforms: { android: { output: 'project', appBundle: true } } } });
    expect(m.packaging?.platforms?.android).toEqual({ output: 'project', appBundle: true });
    const bad = parseManifest({ name: 'X', packaging: { platforms: { android: { output: 'zip', appBundle: 'yes' } } } });
    expect(bad.packaging?.platforms?.android).toBeUndefined();
  });

  it('keeps the graphics API an Android build draws through, and reads only the three it knows', () => {
    for (const graphics of ['auto', 'gles', 'vulkan'] as const) {
      expect(parseManifest({ name: 'X', packaging: { platforms: { android: { graphics } } } }).packaging?.platforms?.android)
        .toEqual({ graphics });
    }
    const bad = parseManifest({ name: 'X', packaging: { platforms: { android: { graphics: 'metal' } } } });
    expect(bad.packaging?.platforms?.android).toBeUndefined();
  });

  it('keeps whether an Android package carries the emulator ABI, and reads only a boolean', () => {
    const on = parseManifest({ name: 'X', packaging: { platforms: { android: { emulatorAbi: true } } } });
    expect(on.packaging?.platforms?.android).toEqual({ emulatorAbi: true });
    const bad = parseManifest({ name: 'X', packaging: { platforms: { android: { emulatorAbi: 'yes' } } } });
    expect(bad.packaging?.platforms?.android).toBeUndefined();
  });

  it('parses excludeScenes, dropping non-string / empty entries', () => {
    const m = parseManifest({
      name: 'X',
      packaging: { excludeScenes: ['assets/scenes/dev.esscene', '', 7, 'assets/scenes/test.esscene'] },
    });
    expect(m.packaging?.excludeScenes).toEqual(['assets/scenes/dev.esscene', 'assets/scenes/test.esscene']);
    // An empty list is no list.
    expect(parseManifest({ name: 'X', packaging: { excludeScenes: [] } }).packaging).toBeUndefined();
  });

  it('omits packaging when absent', () => {
    expect(parseManifest({ name: 'X' }).packaging).toBeUndefined();
  });

  it('parses per-platform packaging config, dropping unknown fields', () => {
    const m = parseManifest({
      name: 'X',
      packaging: {
        platforms: {
          wechat: { appid: 'wx123', junk: 1 },
          desktop: { appId: 'com.x.y', productName: 'Y', extra: 'z' },
        },
      },
    });
    expect(m.packaging?.platforms).toEqual({
      wechat: { appid: 'wx123' },
      desktop: { appId: 'com.x.y', productName: 'Y' },
    });
  });
});

describe('parseManifest — orientation (unified, project-wide)', () => {
  it('parses a top-level orientation', () => {
    expect(parseManifest({ name: 'X', packaging: { orientation: 'landscape' } }).packaging?.orientation).toBe('landscape');
    expect(parseManifest({ name: 'X', packaging: { orientation: 'portrait' } }).packaging?.orientation).toBe('portrait');
  });

  it('parses the playable ad network, and drops an empty one', () => {
    expect(parseManifest({ name: 'X', packaging: { platforms: { playable: { network: 'meta' } } } })
      .packaging?.platforms?.playable?.network).toBe('meta');
    // An empty string is not a selection — it must fall through to generic.
    expect(parseManifest({ name: 'X', packaging: { platforms: { playable: { network: '' } } } })
      .packaging?.platforms).toBeUndefined();
  });

  it('parses when a playable tells its network it is ready, and drops a value it does not know', () => {
    const ready = (value: unknown) => parseManifest({ name: 'X', packaging: { platforms: { playable: { network: 'meta', ready: value } } } })
      .packaging?.platforms?.playable?.ready;
    expect(ready('after-ident')).toBe('after-ident');
    expect(ready('start')).toBe('start');
    expect(ready('later')).toBeUndefined();
    expect(ready(undefined)).toBeUndefined();
  });

  it('drops an invalid top-level orientation', () => {
    expect(parseManifest({ name: 'X', packaging: { orientation: 'diagonal' } }).packaging).toBeUndefined();
  });

  it('migrates a legacy wechat.orientation to the top level, dropping the per-platform field', () => {
    const m = parseManifest({
      name: 'X',
      packaging: { platforms: { wechat: { appid: 'wx1', orientation: 'landscape' } } },
    });
    expect(m.packaging?.orientation).toBe('landscape');
    expect(m.packaging?.platforms).toEqual({ wechat: { appid: 'wx1' } }); // orientation hoisted out
  });

  it('migrates a legacy playable.orientation and drops the (now-empty) playable block', () => {
    const m = parseManifest({
      name: 'X',
      packaging: { platforms: { playable: { orientation: 'portrait' } } },
    });
    expect(m.packaging?.orientation).toBe('portrait');
    expect(m.packaging?.platforms).toBeUndefined(); // playable had only orientation → gone
  });

  it('prefers an explicit top-level orientation over a legacy per-platform one', () => {
    const m = parseManifest({
      name: 'X',
      packaging: { orientation: 'portrait', platforms: { wechat: { orientation: 'landscape' } } },
    });
    expect(m.packaging?.orientation).toBe('portrait');
  });

  it('prefers wechat over playable when both legacy fields are present', () => {
    const m = parseManifest({
      name: 'X',
      packaging: { platforms: { wechat: { orientation: 'landscape' }, playable: { orientation: 'portrait' } } },
    });
    expect(m.packaging?.orientation).toBe('landscape');
  });
});

describe('resolveOrientation / orientationFromDesignResolution', () => {
  it('derives orientation from the design resolution aspect', () => {
    expect(orientationFromDesignResolution({ width: 1920, height: 1080 })).toBe('landscape');
    expect(orientationFromDesignResolution({ width: 1080, height: 1920 })).toBe('portrait');
    expect(orientationFromDesignResolution({ width: 800, height: 800 })).toBe('landscape'); // square ⇒ landscape
    expect(orientationFromDesignResolution(undefined)).toBe('landscape'); // engine default 1920×1080
  });

  it('resolves the explicit setting first, else derives from the design resolution', () => {
    expect(resolveOrientation({ packaging: { orientation: 'portrait' }, designResolution: { width: 1920, height: 1080 } })).toBe('portrait');
    expect(resolveOrientation({ designResolution: { width: 1080, height: 1920 } })).toBe('portrait');
    expect(resolveOrientation({ designResolution: { width: 1280, height: 720 } })).toBe('landscape');
    expect(resolveOrientation({})).toBe('landscape'); // no packaging, no design res
  });
});

describe('the scenes a package ships', () => {
  it('are the startup scene and the scenes folder, less excluded folders and scenes, with names reserved before the exclusions', async () => {
    const { shippedSceneEntries } = await import('../src/project/sceneNames');
    const paths = ['assets/scenes/Main.esscene', 'assets/scenes/Sandbox.esscene', 'assets/scenes/wip/Try.esscene', 'assets/dev/Lab.esscene'];
    const shipped = shippedSceneEntries(paths, {
      scenesDir: 'assets/scenes', startup: 'assets/scenes/Main.esscene',
      excludeScenes: ['assets/scenes/Sandbox.esscene'], excludedFolders: ['assets/scenes/wip'],
    });
    expect(shipped).toEqual([{ name: 'Main', path: 'assets/scenes/Main.esscene' }]);
    // A scene kept on purpose (the one previewed) ships whatever excludes it.
    expect(shippedSceneEntries(['assets/dev/Lab.esscene', ...paths], { scenesDir: 'assets/scenes', startup: 'assets/scenes/Main.esscene', keep: ['assets/dev/Lab.esscene'] })
      .map((scene) => scene.path)).toEqual(['assets/dev/Lab.esscene', 'assets/scenes/Main.esscene', 'assets/scenes/Sandbox.esscene', 'assets/scenes/wip/Try.esscene']);
  });
});
