// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    orientationHtml.ts
 * @brief   The web export's orientation lock and optional "rotate your device" overlay.
 *
 * Web only: a playable's container aspect is not the phone's, so the overlay would hide the game for good. The
 * overlay is off by default (packaging.platforms.web.rotateHint); the lock is best-effort.
 */
import { createHash } from 'node:crypto';
import { escapeHtml } from './splash';
import type { ScreenOrientation } from '../project/format';

export type { ScreenOrientation };

/** CSS where the `#rotate-hint` overlay replaces the canvas when the device is turned the wrong way. */
export function orientationCss(orientation: ScreenOrientation): string {
  const wrong = orientation === 'landscape' ? 'portrait' : 'landscape';
  return (
    '#rotate-hint{display:none;position:fixed;inset:0;z-index:10;flex-direction:column;' +
    'align-items:center;justify-content:center;gap:16px;background:#0e121b;color:#c7d0e0;' +
    "font:600 15px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif;text-align:center;padding:24px;}" +
    '#rotate-hint .rotate-glyph{font-size:44px;animation:rotate-nudge 1.8s ease-in-out infinite;}' +
    '@keyframes rotate-nudge{0%,55%{transform:rotate(0)}75%,100%{transform:rotate(-90deg)}}' +
    // Touch screens only: a desktop window cannot be turned, so it always shows the game, letterboxed.
    `@media (orientation:${wrong}) and (pointer:coarse){#canvas{display:none!important;}#rotate-hint{display:flex;}}`
  );
}

/** Sits alongside the canvas. */
export function orientationOverlayHtml(orientation: ScreenOrientation, text?: string): string {
  return `<div id="rotate-hint" role="alert"><div class="rotate-glyph">📱</div><p>${escapeHtml(text ?? `Rotate your device to ${orientation}`)}</p></div>`;
}

function orientationLockJs(orientation: ScreenOrientation): string {
  return `try{var o=screen.orientation;o&&o.lock&&o.lock(${JSON.stringify(orientation)}).catch(function(){});}catch(e){}`;
}

/** Best-effort orientation lock, as a raw <script> so the web and inlined-playable pages can both use it. */
export function orientationLockScript(orientation: ScreenOrientation): string {
  return `<script>${orientationLockJs(orientation)}</script>`;
}

/** A page that pins `script-src` must list this hash, or the inline lock script is silently blocked. */
export function orientationLockCspHash(orientation: ScreenOrientation): string {
  return `sha256-${createHash('sha256').update(orientationLockJs(orientation)).digest('base64')}`;
}
