// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, vi } from 'vitest';
import { uiHitAtScreen, uiHitTestWorld, uiPickWorld, uiPickAllWorld, uiPointerAtDepth, type PickableWorld } from '../src/ui/util/ui-pick';
import type { Entity } from '../src/types';
import { UICameraInfo } from '../src/ui/core/ui-camera-info';
import { ScreenOverlay } from '../src/ui/core/screen-overlay';

const REGISTRY = { registry: true };

/** A world whose engine core is the given stub — the pair the helpers resolve. */
const world = (engine: unknown, registry: unknown = REGISTRY) =>
  ({ getWasmModule: () => engine, getCppRegistry: () => registry }) as unknown as PickableWorld;

const hitTester = (hit: number) =>
  ({ uiHitTest_update: vi.fn(), uiHitTest_getHitEntity: () => hit }) as any;

/** A pointer straight down -Z, which is what an orthographic camera casts. */
const rayAt = (x: number, y: number) =>
  ({ origin: { x, y, z: 1000 }, dir: { x: 0, y: 0, z: -1 } });

describe('uiPointerAtDepth', () => {
  it.each([false, true])('discards the previous inverse when a projection becomes singular (overlay=%s)', screenDomain => {
    const projection = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]);
    const camera = { ...UICameraInfo._default, valid: true, viewProjection: projection, vpW: 100, vpH: 100 };
    const overlay = { ...ScreenOverlay._default, active: true, projection, vpW: 100, vpH: 100 };
    const w = world({ ui_isScreenDomain: () => screenDomain });
    const pick = () => uiPointerAtDepth(w, 1 as Entity, camera, overlay, 0, { screenX: 75, screenY: 50 });
    expect(pick()).toEqual({ x: 0.5, y: 0 });
    projection[0] = 0;
    expect(pick()).toBeNull();
    projection[0] = 2;
    expect(pick()).toEqual({ x: 0.25, y: 0 });
  });

  it.each([false, true])('resolves shallow rays only inside the visible depth range (overlay=%s)', screenDomain => {
    const slope = 2 ** -36;
    // Clip Z is world X / 4, and the center ray moves along Z = slope * X.
    const projection = new Float32Array([-slope, 0, .25, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
    const camera = { ...UICameraInfo._default, valid: true, viewProjection: projection, vpW: 100, vpH: 100 };
    const overlay = { ...ScreenOverlay._default, active: true, projection, vpW: 100, vpH: 100 };
    const w = world({ ui_isScreenDomain: () => screenDomain });
    const at = (z: number) => uiPointerAtDepth(w, 1 as Entity, camera, overlay, z, { screenX: 50, screenY: 50 });
    expect(at(2 * slope)).toEqual({ x: 2, y: 0 });
    expect(at(4 * slope)).toEqual({ x: 4, y: 0 });
    expect(at(5 * slope)).toBeNull();
    expect(at(-5 * slope)).toBeNull();
    projection[0] = 0;
    expect(at(0)).toBeNull();
  });
});

describe('uiHitTestWorld', () => {
  it('passes the camera limit and keeps an explicitly unbounded screen ray', () => {
    const update = vi.fn();
    const engine = { uiHitTest_updateClippedDomains: update, uiHitTest_getHitEntityInWorld: () => 9 };
    expect(uiHitTestWorld(world(engine), { ...rayAt(10, 20), maxDistance: 50 }, rayAt(30, 40))).toBe(9);
    expect(update).toHaveBeenCalledWith(REGISTRY, 10, 20, 1000, 0, 0, -1, 50, 30, 40, 1000, 0, 0, -1, -1);
  });

  it('reads the result for the registry that cast the ray', () => {
    const get = vi.fn(() => 41);
    const engine = { uiHitTest_update: vi.fn(), uiHitTest_getHitEntityInWorld: get, uiHitTest_getHitEntity: () => 99 };
    expect(uiHitTestWorld(world(engine), rayAt(0, 0))).toBe(41);
    expect(get).toHaveBeenCalledWith(REGISTRY);
  });
  it('returns the hit entity', () => {
    const engine = hitTester(42);
    expect(uiHitTestWorld(world(engine), rayAt(10, 20))).toBe(42);
    // Six floats, not two: the engine is handed the ray, not a plane point.
    expect(engine.uiHitTest_update).toHaveBeenCalledWith(REGISTRY, 10, 20, 1000, 0, 0, -1);
  });

  it('maps the no-hit sentinel to null', () => {
    expect(uiHitTestWorld(world(hitTester(0xffffffff)), rayAt(0, 0))).toBeNull();
  });

  it('answers null when the world has no engine core behind it', () => {
    expect(uiHitTestWorld(world(null), rayAt(1, 2))).toBeNull();
  });

  it('answers null when the engine is there but no registry is bound', () => {
    expect(uiHitTestWorld(world(hitTester(42), null), rayAt(1, 2))).toBeNull();
  });
});

describe('uiPickWorld', () => {
  it('picks through the world it is given', () => {
    const engine = { uiHitTest_pick: vi.fn(() => 9) } as any;
    expect(uiPickWorld(world(engine), 3, 4)).toBe(9);
    expect(engine.uiHitTest_pick).toHaveBeenCalledWith(REGISTRY, 3, 4);
  });

  it('maps the no-hit sentinel to null', () => {
    expect(uiPickWorld(world({ uiHitTest_pick: () => 0xffffffff } as any), 0, 0)).toBeNull();
  });

  it('answers null on a core that does not carry the entry point', () => {
    expect(uiPickWorld(world({} as any), 0, 0)).toBeNull();
  });
});

describe('uiHitAtScreen', () => {
  it('uses the active projection with a single-ray core and rejects results from the inactive domain', () => {
    const engine = { ...hitTester(42), ui_isScreenDomain: vi.fn(() => true) };
    const projection = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,-1,0, 0,0,0,1]);
    const overlay = { ...ScreenOverlay._default, active: true, projection, vpX: 50, vpW: 100, vpH: 100 };
    expect(uiHitAtScreen(world(engine), UICameraInfo._default, overlay, 100, 50)).toBe(42);
    expect(engine.uiHitTest_update).toHaveBeenCalledWith(REGISTRY, 0, 0, 1, 0, 0, -1);
    engine.ui_isScreenDomain.mockReturnValue(false);
    expect(uiHitAtScreen(world(engine), UICameraInfo._default, overlay, 100, 50)).toBeNull();
    engine.uiHitTest_update.mockClear();
    expect(uiHitAtScreen(world(engine), UICameraInfo._default, overlay, 150, 50)).toBeNull();
    expect(engine.uiHitTest_update).not.toHaveBeenCalled();
  });
});

describe('uiPickAllWorld', () => {
  it('reads each entry from the registry that produced the list', () => {
    const get = vi.fn((_registry: unknown, index: number) => 40 + index);
    const engine = { uiHitTest_pickAll: () => 2, uiHitTest_pickResultInWorld: get, uiHitTest_pickResult: () => 99 };
    expect(uiPickAllWorld(world(engine), 0, 0)).toEqual([40, 41]);
    expect(get.mock.calls).toEqual([[REGISTRY, 0], [REGISTRY, 1]]);
  });
  it('collects the results, dropping the sentinel', () => {
    const results = [5, 0xffffffff, 6];
    const engine = {
      uiHitTest_pickAll: vi.fn(() => results.length),
      uiHitTest_pickResult: (i: number) => results[i],
    } as any;
    expect(uiPickAllWorld(world(engine), 1, 1)).toEqual([5, 6]);
    expect(engine.uiHitTest_pickAll).toHaveBeenCalledWith(REGISTRY, 1, 1);
  });

  it('answers empty on a core that does not carry the entry points', () => {
    expect(uiPickAllWorld(world({} as any), 0, 0)).toEqual([]);
  });
});
