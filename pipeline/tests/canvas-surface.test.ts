// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it, vi } from 'vitest';
import { canvasSurfaceSize, watchCanvasSurface } from '../src/runtime/canvasSurface';

const win = (dpr: number) => {
  const listeners = new Map<string, () => void>();
  return {
    devicePixelRatio: dpr, innerWidth: 1280, innerHeight: 720, listeners,
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as Window & { listeners: Map<string, () => void> };
};
const canvas = (width: number, height: number) => ({ getBoundingClientRect: () => ({ width, height }) }) as HTMLElement;

it('draws at the canvas box the page gives it, not the window, so a centred canvas is not stretched', () => {
  // The browser preview shaped to 800x600 in a 1280x720 window: a 960x720 box.
  expect(canvasSurfaceSize(canvas(960, 720), win(1))).toEqual({ width: 960, height: 720 });
  expect(canvasSurfaceSize(canvas(960, 720), win(2))).toEqual({ width: 1920, height: 1440 });
  expect(canvasSurfaceSize(canvas(1200.5, 900), win(1.25))).toEqual({ width: 1500, height: 1125 });
});

it('takes the window before the canvas has a box', () => {
  expect(canvasSurfaceSize(canvas(0, 0), win(1.5))).toEqual({ width: 1920, height: 1080 });
});

it('resizes on a window resize and stops when told', () => {
  const w = win(1), resize = vi.fn();
  const stop = watchCanvasSurface(canvas(10, 10), resize, w);
  w.listeners.get('resize')?.();
  expect(resize).toHaveBeenCalledOnce();
  stop();
  expect(w.listeners.has('resize')).toBe(false);
});
