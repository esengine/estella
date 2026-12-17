// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    canvasSurface.ts
 * @brief   Sizes the game canvas's drawing buffer from the box the page gives it.
 *
 * The buffer must be the canvas's own box times the device pixel ratio, not the window's size: a page that embeds the
 * game in another box (a preview shaped to a target screen, a site column) would otherwise draw it squashed.
 */

/** The laid-out box in device pixels, or the window's before the canvas has a box. */
export function canvasSurfaceSize(canvas: HTMLElement, win: Window = window): { width: number; height: number } {
  const dpr = win.devicePixelRatio || 1;
  const box = canvas.getBoundingClientRect();
  const width = box.width > 0 ? box.width : win.innerWidth;
  const height = box.height > 0 ? box.height : win.innerHeight;
  return { width: Math.max(1, Math.floor(width * dpr)), height: Math.max(1, Math.floor(height * dpr)) };
}

/** Calls @p resize whenever the canvas box or pixel ratio may have changed, window resize or not. Returns the stop function. */
export function watchCanvasSurface(canvas: HTMLElement, resize: () => void, win: Window = window): () => void {
  win.addEventListener('resize', resize);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  observer?.observe(canvas);
  return () => {
    win.removeEventListener('resize', resize);
    observer?.disconnect();
  };
}
