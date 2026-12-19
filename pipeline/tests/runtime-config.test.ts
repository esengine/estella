// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  runtimeConfig — the one derivation of "what the game will run with".
 *
 * The play realm and every exported build read this, so what it says a project
 * runs with IS what both do. The cases here are the ones a second, hand-written
 * copy of the list used to get wrong: a mask that never made it out of the
 * editor, and a default that has to stay expressed by ABSENCE or an untouched
 * project ships different bytes.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RUNTIME_CONFIG, packagedRuntimeFields, runtimeConfigOf, withAudioLoadTypes,
} from '../src/project/runtimeConfig';
import { importerDefaults } from '../src/project/importSettings';
import { DELIVERY_TARGETS, deliveryTargetOf } from '../src/project/platforms';
import { parseManifest, TARGET_QUALITY_DEFAULTS, targetQualityOf } from '../src/project/format';
import { audioLoadTypeOf } from '../src/assets/audioCook';

describe('runtimeConfigOf', () => {
  it('carries the same normalized quality policy into exported builds', () => {
    const rc = runtimeConfigOf({ features: { rendering: {
      quality: { mode: 'low', dynamicResolution: true, targetFps: 30 },
    } } });
    expect(packagedRuntimeFields(rc).quality).toEqual(rc.quality);
    expect(rc.quality.targetFps).toBe(30);
    expect(packagedRuntimeFields(runtimeConfigOf({}))).not.toHaveProperty('quality');
  });
  it('answers with the engine defaults for a project that declares nothing', () => {
    const rc = runtimeConfigOf({});
    expect(rc.ySortLayers).toBe(0);
    expect(rc.depthLayers).toBe(0);
    expect(rc.colorSpace).toBe('gamma');
    // The device clamps this later; 4 is what the project asks for by default,
    // which is what a browser gives its own drawing buffer.
    expect(rc.msaaSamples).toBe(4);
    expect(rc.outputTransform).toBe('none');
    expect(rc.uiTheme).toBe('dark');
    expect(rc.uiThemeColors).toEqual({});
    expect(rc.physicsEnabled).toBe(false);
    expect(rc.audioConfig).toEqual({});
    expect(rc.screenFit.scaleMode).toBe(-1); // fit off
    expect(rc.physicsConfig.gravity).toEqual({ x: 0, y: -9.81 });
    expect(rc).toEqual(DEFAULT_RUNTIME_CONFIG);
  });

  it.each([
    [true, false], [false, true], [true, true], [false, false], [undefined, undefined], ['false', 1],
  ])('exports only enabled render scheduling options (%s, %s)', (threadedRendering, asyncCompute) => {
    const manifest = parseManifest({ name: 'Rendering', features: { rendering: { threadedRendering, asyncCompute } } });
    const runtime = runtimeConfigOf(manifest);
    for (const platform of ['web', 'desktop', 'ios']) {
      const fields = packagedRuntimeFields(runtime, platform);
      expect(fields.threadedRendering).toBe(threadedRendering === true ? true : undefined);
      expect(fields.asyncCompute).toBe(asyncCompute === true ? true : undefined);
    }
  });

  it('turns the sorting-layer lists into the masks the renderer takes', () => {
    const rc = runtimeConfigOf({
      features: { rendering: { ySortLayers: [0, 3], depthLayers: [1, 2] } },
    });
    expect(rc.ySortLayers).toBe(0b1001);
    expect(rc.depthLayers).toBe(0b0110);
  });

  it('drops layer indices no 32-bit mask can carry, rather than wrapping them', () => {
    const rc = runtimeConfigOf({
      features: { rendering: { depthLayers: [-1, 0, 31, 32, 1.5] } },
    });
    // Bit 31 + bit 0, UNSIGNED: the mask crosses to C++ as a u32, so a signed
    // `|` result here would be a different number than the renderer receives.
    expect(rc.depthLayers).toBe(((1 << 31) >>> 0) + 1);
  });

  it('sends the collision matrix only when it actually restricts a pair', () => {
    const open = runtimeConfigOf({ features: { physics: { collisionLayerMasks: [0xffff, 0xffff] } } });
    expect(open.physicsConfig.collisionLayerMasks).toBeUndefined();

    const restricted = runtimeConfigOf({ features: { physics: { collisionLayerMasks: [0xfffe] } } });
    expect(restricted.physicsConfig.collisionLayerMasks?.[0]).toBe(0xfffe);
    expect(restricted.physicsConfig.collisionLayerMasks).toHaveLength(16); // padded to the filter bits
  });

  it('folds the solver defaults in, so the settings page and the game agree', () => {
    const rc = runtimeConfigOf({ features: { physics: { enabled: true, subStepCount: 8 } } });
    expect(rc.physicsEnabled).toBe(true);
    expect(rc.physicsConfig.subStepCount).toBe(8);
    expect(rc.physicsConfig.fixedTimestep).toBeCloseTo(1 / 60, 9);
    expect(rc.physicsConfig.enableSleep).toBe(true);
  });
});

describe('packagedRuntimeFields', () => {
  // Absence IS the default in game.config.json, so an untouched project carries
  // nothing it did not declare.
  it('carries only the design resolution for a project that declared nothing', () => {
    // Not a setting a project opts into: every project HAS a design resolution,
    // and a desktop window opens at it. Everything else stays absent so a build
    // with default settings keeps the config it has always had.
    expect(packagedRuntimeFields(runtimeConfigOf({}))).toEqual({
      screenFit: { designWidth: 1920, designHeight: 1080, scaleMode: -1, matchWidthOrHeight: 0.5, renderPolicy: 0 },
    });
  });

  it('carries the 2.5D depth mask — the field that used to reach Play and no build', () => {
    const fields = packagedRuntimeFields(runtimeConfigOf({
      features: { rendering: { depthLayers: [1, 2] } },
    }));
    expect(fields.depthLayers).toBe(0b110);
  });

  it('carries the full-resolution layers into a build, and leaves them out when none is named', () => {
    const rc = runtimeConfigOf({ features: { rendering: { fullResolutionLayers: [3, 40] } } });
    expect(rc.fullResolutionLayers).toBe(0b1000);
    expect(packagedRuntimeFields(rc).fullResolutionLayers).toBe(0b1000);
    expect(packagedRuntimeFields(runtimeConfigOf({})).fullResolutionLayers).toBeUndefined();
  });

  it('reads the neutral output transform and ships it', () => {
    const rc = runtimeConfigOf({ features: { rendering: { outputTransform: 'neutral' } } });
    expect(rc.outputTransform).toBe('neutral');
    expect(packagedRuntimeFields(rc).outputTransform).toBe('neutral');
  });

  it('carries every non-default and nothing else', () => {
    const fields = packagedRuntimeFields(runtimeConfigOf({
      designResolution: { width: 800, height: 600 },
      features: {
        rendering: {
          ySortLayers: [1], depthLayers: [2], colorSpace: 'linear',
          outputTransform: 'aces', cameraScaleMode: 'expand', msaa: 1,
        },
        ui: { theme: 'light', colors: { accent: '#ff0000ff' } },
      },
    }));
    expect(Object.keys(fields).sort()).toEqual(
      ['colorSpace', 'depthLayers', 'msaaSamples', 'outputTransform', 'screenFit', 'uiTheme',
       'uiThemeColors', 'ySortLayers'],
    );
    expect(fields.screenFit).toEqual({
      designWidth: 800, designHeight: 600, scaleMode: 2, matchWidthOrHeight: 0.5, renderPolicy: 0
    });
  });

  // The design resolution is what a desktop window opens at, and a window has a
  // size whether or not the camera scales to it — so it ships even with the fit
  // off, which is the case every project starts in.
  it('carries the design resolution even when the camera fit is off', () => {
    const fields = packagedRuntimeFields(runtimeConfigOf({
      designResolution: { width: 1080, height: 1920 },
    }));
    expect(fields.screenFit).toEqual({
      designWidth: 1080, designHeight: 1920, scaleMode: -1, matchWidthOrHeight: 0.5, renderPolicy: 0
    });
  });

  // Physics and the mixer used to reach Play and no shipped build at all, so a
  // game verified in Play could ship with different gravity and a silent mixer.
  it('carries physics and the mixer, which used to reach Play and no build', () => {
    const fields = packagedRuntimeFields(runtimeConfigOf({
      features: {
        physics: { enabled: true, gravity: { x: 0, y: -20 }, collisionLayerMasks: [0xfffe] },
        audio: { buses: [{ name: 'sfx', volume: 0.5 }] },
      },
    }));
    expect(fields.physicsEnabled).toBe(true);
    expect(fields.physicsConfig?.gravity).toEqual({ x: 0, y: -20 });
    expect(fields.physicsConfig?.collisionLayerMasks?.[0]).toBe(0xfffe);
    expect(fields.audioConfig?.buses?.[0]).toEqual({ name: 'sfx', volume: 0.5 });
  });

  // ...but only when declared: a default world would otherwise be spelled out in
  // every existing build's config, and a runtime falls back to the same values.
  it('omits a physics world and a mixer that are just the defaults', () => {
    const declaredButDefault = packagedRuntimeFields(runtimeConfigOf({
      features: { physics: { gravity: { x: 0, y: -9.81 } }, audio: {} },
    }));
    expect(declaredButDefault.physicsConfig).toBeUndefined();
    expect(declaredButDefault.audioConfig).toBeUndefined();
    expect(declaredButDefault.physicsEnabled).toBeUndefined();
  });

  // The editor's live project state is not a manifest object, but it has the two
  // fields this reads — that structural match is what lets one derivation serve
  // the renderer and the main process.
  it('reads a project state as readily as a parsed manifest', () => {
    const state = { name: 'X', root: '/p', designResolution: { width: 640, height: 480 }, features: {} };
    expect(runtimeConfigOf(state).screenFit.designWidth).toBe(640);
  });
});

describe('how an audio clip loads', () => {
  it('is Auto until the importer says otherwise, and a hand-edited value cannot break the cook', () => {
    expect(importerDefaults('audio').loadType).toBe('auto');
    expect(audioLoadTypeOf(undefined)).toBeNull();
    expect(audioLoadTypeOf({ loadType: 'auto' })).toBeNull();
    expect(audioLoadTypeOf({ loadType: 'streaming' })).toBe('streaming');
    expect(audioLoadTypeOf({ loadType: 'decompress' })).toBe('decompress');
    expect(audioLoadTypeOf({ loadType: 'sideways' })).toBeNull();
  });

  it('rides the packaged audio config only when a clip asked for something', () => {
    expect(packagedRuntimeFields(DEFAULT_RUNTIME_CONFIG).audioConfig).toBeUndefined();
    expect(packagedRuntimeFields(withAudioLoadTypes(DEFAULT_RUNTIME_CONFIG, {})).audioConfig).toBeUndefined();
    // What the cook's encoding did to a clip rides in the same place, with or without a load type beside it.
    const encoded = { 'assets/theme.wav': { seconds: 53.3, lead: 0.02506 } };
    expect(packagedRuntimeFields(withAudioLoadTypes(DEFAULT_RUNTIME_CONFIG, {}, encoded)).audioConfig).toEqual({ encoded });
    expect(packagedRuntimeFields(withAudioLoadTypes(DEFAULT_RUNTIME_CONFIG, { 'assets/bgm.mp3': 'streaming' }, encoded)).audioConfig)
      .toEqual({ loadTypes: { 'assets/bgm.mp3': 'streaming' }, encoded });
    expect(packagedRuntimeFields(withAudioLoadTypes(DEFAULT_RUNTIME_CONFIG, {}, {})).audioConfig).toBeUndefined();
    const rc = withAudioLoadTypes(DEFAULT_RUNTIME_CONFIG, { 'assets/bgm.mp3': 'streaming' });
    expect(packagedRuntimeFields(rc).audioConfig).toEqual({ loadTypes: { 'assets/bgm.mp3': 'streaming' } });
    expect(DEFAULT_RUNTIME_CONFIG.audioConfig.loadTypes).toBeUndefined();
  });
});

describe('Web shader compilation through a saved project', () => {
  function reopened(quality?: Record<string, unknown>) {
    const manifest = parseManifest({ name: 'Shader defaults', features: { rendering: { quality } } });
    return runtimeConfigOf(parseManifest(JSON.parse(JSON.stringify(manifest))));
  }

  it('enables compilation for a Web export without selecting a device tier or enabling warm-up', () => {
    for (const rc of [DEFAULT_RUNTIME_CONFIG, reopened({}), reopened({ targetFps: 30 })]) {
      expect(packagedRuntimeFields(rc, 'web').quality).toEqual({ asyncShaderCompile: true });
      for (const target of ['desktop', 'android', 'playable']) {
        expect(packagedRuntimeFields(rc, target).quality).toBeUndefined();
      }
      // A mini-game phone runs its full picture unless the project picks a level for it: that is shipped, as the runtime's own answer is medium.
      expect(packagedRuntimeFields(rc, 'wechat').quality).toEqual({ handheldMode: 'off' });
    }
    const settings = packagedRuntimeFields(reopened({ prewarmShaders: true }), 'web').quality;
    expect(settings).toMatchObject({ asyncShaderCompile: true, prewarmShaders: true });
    expect(settings).not.toHaveProperty('mode');
    expect(packagedRuntimeFields(reopened({ mode: 'off' }), 'web').quality)
      .toMatchObject({ asyncShaderCompile: true, mode: 'off' });
  });

  it.each([false, true])('keeps an explicit %s through reopening and packaging', (asyncShaderCompile) => {
    expect(packagedRuntimeFields(reopened({ asyncShaderCompile }), 'web').quality?.asyncShaderCompile).toBe(asyncShaderCompile);
    const rc = reopened({ mode: 'auto', targetFps: 45, prewarmShaders: true, asyncShaderCompile });
    for (const platform of ['web', 'desktop', 'wechat', 'playable']) {
      expect(packagedRuntimeFields(rc, platform).quality).toMatchObject({ mode: 'auto', targetFps: 45, prewarmShaders: true, asyncShaderCompile });
    }
  });
});

describe('the quality block that ships with the level off', () => {
  it('carries a delivery choice, because it holds whatever the level', () => {
    for (const choice of [{ asyncShaderCompile: true }, { prewarmShaders: true }, { renderOnDemand: true }, { waitForGpu: true }]) {
      const rc = runtimeConfigOf({ features: { rendering: { quality: { mode: 'off', ...choice } } } });
      expect(packagedRuntimeFields(rc).quality).toEqual(rc.quality);
      expect(packagedRuntimeFields(rc).quality?.mode).toBe('off');
    }
  });
  it('ships a level named off, or a phone would read it as none named and take medium', () => {
    const rc = runtimeConfigOf({ features: { rendering: { quality: { mode: 'off', targetFps: 30 } } } });
    expect(packagedRuntimeFields(rc).quality?.mode).toBe('off');
  });
  it('leaves the block out when the project says nothing in it', () => {
    expect(packagedRuntimeFields(runtimeConfigOf({ features: { rendering: {} } }))).not.toHaveProperty('quality');
    expect(packagedRuntimeFields(runtimeConfigOf({ features: { rendering: { quality: { targetFps: 30 } } } }))).not.toHaveProperty('quality');
  });
  it('ships delivery choices with no level when none is named', () => {
    const fields = packagedRuntimeFields(runtimeConfigOf({ features: { rendering: { quality: { renderOnDemand: true } } } }));
    expect(fields.quality?.renderOnDemand).toBe(true);
    expect(fields.quality).not.toHaveProperty('mode');
  });
});

describe('the runtime tuning', () => {
  it('is empty for a project that declares nothing, and ships nothing', () => {
    const rc = runtimeConfigOf({});
    expect(rc.runtime).toEqual({});
    expect(packagedRuntimeFields(rc)).not.toHaveProperty('runtime');
  });
  it('ships only what differs from the engine, held to its range', () => {
    const rc = runtimeConfigOf({ features: { runtime: {
      maxDeltaTime: 0.25, // the engine's own value: absence is how a default is written
      assetLoadTimeout: 60000, textureCacheBudget: 128 * 1024 * 1024, maxFixedSteps: 1000, sceneTransitionColor: '#FF0000',
    } } });
    expect(rc.runtime).toEqual({
      assetLoadTimeout: 60000, textureCacheBudget: 128 * 1024 * 1024, maxFixedSteps: 64, sceneTransitionColor: '#ff0000',
    });
    expect(packagedRuntimeFields(rc).runtime).toEqual(rc.runtime);
  });
  it('drops a field of the wrong type instead of inventing a value', () => {
    const rc = runtimeConfigOf({ features: { runtime: { maxDeltaTime: '1', defaultFontFamily: 5, sceneTransitionColor: 'red' } as never } });
    expect(rc.runtime).toEqual({});
  });
});

/**
 * What differs by where a package runs is a setting with a column per target, each showing its default: a rule in the
 * export that only its description named was a setting nobody could see or change per target.
 */
describe('the quality choices a project makes per target', () => {
  function reopened(quality: Record<string, unknown>) {
    const manifest = parseManifest({ name: 'Targets', features: { rendering: { quality } } });
    return runtimeConfigOf(parseManifest(JSON.parse(JSON.stringify(manifest))));
  }

  it('reach the package of their own target and no other, through saving and reopening', () => {
    const rc = reopened({ targets: { minigame: { handheldMode: 'medium', asyncShaderCompile: true }, web: { asyncShaderCompile: false } } });
    expect(packagedRuntimeFields(rc, 'wechat').quality).toEqual({ asyncShaderCompile: true });
    expect(packagedRuntimeFields(rc, 'web').quality).toEqual({ asyncShaderCompile: false });
    expect(packagedRuntimeFields(rc, 'android').quality).toBeUndefined();
  });

  it('take each target\'s default where the project says nothing, the defaults the settings rows show', () => {
    for (const target of DELIVERY_TARGETS) {
      expect(targetQualityOf(undefined, target)).toEqual(TARGET_QUALITY_DEFAULTS[target]);
    }
    expect(targetQualityOf({ targets: { native: { handheldMode: 'low' } } }, 'native'))
      .toEqual({ handheldMode: 'low', asyncShaderCompile: false });
  });

  it('read a project-wide value an older project wrote as every target\'s, below a target\'s own', () => {
    const quality = { asyncShaderCompile: false, targets: { playable: { asyncShaderCompile: true } } };
    expect(targetQualityOf(quality, 'web').asyncShaderCompile).toBe(false);
    expect(targetQualityOf(quality, 'playable').asyncShaderCompile).toBe(true);
  });

  it('drop what no target means', () => {
    expect(reopened({ targets: { web: { handheldMode: 'ultra', asyncShaderCompile: 'yes' }, moon: { handheldMode: 'low' } } }).quality)
      .not.toHaveProperty('targets');
  });

  it('name the target each platform packages for', () => {
    expect(['web', 'playable', 'wechat', 'huawei', 'android', 'desktop'].map(deliveryTargetOf))
      .toEqual(['web', 'playable', 'minigame', 'minigame', 'native', 'native']);
  });
});
