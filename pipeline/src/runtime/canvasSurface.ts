// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  canvasSurface.ts — how many pixels a page's game canvas draws, from the box the page gives it.
 *
 * The drawing buffer has to be the canvas's own box times the device pixel ratio, or the browser stretches the
 * picture to fit. The page an export writes makes the canvas fill the window, so the window's size used to stand in
 * for it; a page that gives the canvas any other box (the editor's browser preview shaped to a target screen, a site
 * embedding the game in a column) then drew a squashed game.
 */

/** The drawing-buffer size for @p canvas: its laid-out box in device pixels, or the window's before it has a box. */
export function canvasSurfaceSize(canvas: HTMLElement, win: Window = window): { width: number; height: number } {
  const dpr = win.devicePixelRatio || 1;
  const box = canvas.getBoundingClientRect();
  const width = box.width > 0 ? box.width : win.innerWidth;
  const height = box.height > 0 ? box.height : win.innerHeight;
  return { width: Math.max(1, Math.floor(width * dpr)), height: Math.max(1, Math.floor(height * dpr)) };
}

/**
 * Call @p resize whenever the canvas's box or the pixel ratio may have changed: the window resizing, and the canvas
 * resized by the page without the window moving. Answers the function that stops watching.
 */
export function watchCanvasSurface(canvas: HTMLElement, resize: () => void, win: Window = window): () => void {
  win.addEventListener('resize', resize);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
  observer?.observe(canvas);
  return () => {
    win.removeEventListener('resize', resize);
    observer?.disconnect();
  };
}
