// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    splash.ts
 * @brief   The exported page's start screen, driven by the SDK's boot stage list.
 *
 * The page carries the markup so it is on screen before `game.js` is fetched; the runtime moves the bar because
 * only `boot()` knows which stage it reached.
 */
import { BOOT_STAGES, BOOT_TOTAL, type BootStage } from '../../../sdk/src/runtime/bootStages';
import { IDENT_MS, IDENT_SCRIPT } from './splashIdent';
import { markIdentDone, SPLASH_FADE_MS } from '../../../sdk/src/runtime/ident';

export { BOOT_STAGES, type BootStage };

/** The page's background and the start screen's, one colour so the fade does not flash through white. */
export const PAGE_BACKGROUND = '#0e121b';
export const SPLASH_TEXT_COLOR = '#c7d0e0';

/** Ids the page and the runtime agree on; `es-` so a game's own markup cannot collide. */
const ROOT = 'es-splash';
const BAR = 'es-splash-bar';
const LABEL = 'es-splash-label';
const MARK = 'es-splash-gl';

const MARK_SCRIPT = IDENT_SCRIPT;


export const splashScript = (): string => MARK_SCRIPT;

export interface SplashLook {
  /** A data: URI, inlined so it is on screen before anything is fetched. */
  logo?: string;
  /** Shortest time on screen, in ms. */
  minMs?: number;
  background?: string;
  engineMark?: boolean;
  /** How long the engine intro plays, in ms. */
  identMs?: number;
  /** Fade-out time in ms; 0 cuts. */
  fadeMs?: number;
  textColor?: string;
  /** One line under the bar for the whole load; absent, the screen carries no engine text. */
  loadingText?: string;
  scriptElsewhere?: boolean;
  /** False: no start screen at all, as in a development preview. */
  shown?: boolean;
  /** Markup of the project's own start screen, in place of everything here. */
  own?: string;
}

function engineMarkCss(identMs: number): string {
  return (
    `#${ROOT}>canvas{position:absolute;inset:0;width:100%;height:100%;}`
    + `#${ROOT}.es-splash-marked .es-splash-logo{position:absolute;left:50%;bottom:9vh;transform:translateX(-50%);max-height:16vh;z-index:1;animation:es-splash-logo .7s ${(identMs - 500) / 1000}s both;}`
    + '@keyframes es-splash-logo{from{opacity:0;}}'
    + `#${ROOT}.es-splash-marked .es-splash-track,#${ROOT}.es-splash-marked #${LABEL}{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);}`
  );
}

/** `background` matches the page so the fade lands on the colour the canvas clears to. */
export function splashCss(background: string, engineMark = true, timing: Pick<SplashLook, 'identMs' | 'fadeMs' | 'textColor'> = {}): string {
  const { identMs = IDENT_MS, fadeMs = SPLASH_FADE_MS, textColor = SPLASH_TEXT_COLOR } = timing;
  return (
    (engineMark ? engineMarkCss(identMs) : '')
    + 
    `#${ROOT} .es-splash-logo{max-width:min(220px,46vw);max-height:30vh;object-fit:contain;}`
    + `#${ROOT}{position:fixed;inset:0;z-index:20;display:flex;flex-direction:column;`
    + `align-items:center;justify-content:center;gap:18px;background:${background};`
    + `color:${textColor};font:500 14px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;`
    + `transition:opacity ${fadeMs / 1000}s ease;padding:24px;text-align:center;}`
    + `#${ROOT}.es-splash-gone{opacity:0;pointer-events:none;}`
    + `#${ROOT} .es-splash-title{font-size:19px;font-weight:650;letter-spacing:.01em;}`
    + `#${ROOT} .es-splash-track{width:min(260px,62vw);height:3px;border-radius:2px;`
    + 'background:rgba(199,208,224,.18);overflow:hidden;}'
    + `#${ROOT} #${BAR}{height:100%;width:0;border-radius:2px;background:currentColor;`
    + 'transition:width .25s ease;}'
    + `#${ROOT} #${LABEL}{font-size:12px;opacity:.72;min-height:1.5em;}`
    // During a stretch with no measure (shaders compiling), a light runs along the track so a still bar is not a hung page.
    + `#${ROOT} .es-splash-track{position:relative;}`
    + `#${ROOT}.es-splash-busy .es-splash-track::after{content:'';position:absolute;top:0;bottom:0;left:-30%;width:30%;`
    + 'background:linear-gradient(90deg,transparent,rgba(255,255,255,.75),transparent);animation:es-splash-run 1.1s linear infinite;}'
    + '@keyframes es-splash-run{to{left:100%;}}'
    + `@media (prefers-reduced-motion:reduce){#${ROOT}.es-splash-busy .es-splash-track::after{animation-duration:3s;}}`
    + `@media (prefers-reduced-motion:reduce){#${ROOT}{transition:none;}}`
  );
}

/** Safe inside an element and inside a quoted attribute. */
export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

/** No script of its own, so the page needs no CSP hash; `minMs` rides on a data attribute for that reason. */
export function splashHtml(title: string, look: SplashLook = {}): string {
  if (look.own !== undefined) return look.own;
  if (look.shown === false) return '';
  const marked = look.engineMark !== false;
  const safe = escapeHtml(title);
  const hold = (look.minMs ? ` data-min-ms="${Math.round(look.minMs)}"` : '') + (marked ? ` data-ident-ms="${look.identMs ?? IDENT_MS}"` : '')
    + (look.fadeMs !== undefined ? ` data-fade-ms="${Math.round(look.fadeMs)}"` : '');
  // With a logo, the title is its alt text rather than a second heading.
  const mark = look.logo
    ? `<img class="es-splash-logo" src="${look.logo}" alt="${safe}">`
    : marked ? '' : `<div class="es-splash-title">${safe}</div>`;
  return `<div id="${ROOT}"${marked ? ' class="es-splash-marked"' : ''} role="status" aria-live="polite"${hold}>`
    + mark
    + (marked ? `<canvas id="${MARK}" role="img" aria-label="Estella"></canvas>` : '')
    + `<div class="es-splash-track"><div id="${BAR}"></div></div>`
    + (look.loadingText ? `<div id="${LABEL}">${escapeHtml(look.loadingText)}</div>` : '')
    + '</div>'
    + (marked && !look.scriptElsewhere ? `<script>${MARK_SCRIPT}</script>` : '');
}

export interface Splash {
  /** Mark a stage finished and advance the bar by that stage's weight. */
  reach(stage: BootStage): void;
  /** Progress `0..1` through an unfinished stage's weight; `engine` alone is 40 of 100. */
  within(stage: BootStage, fraction: number): void;
  /** The boot is in a stretch nothing measures: the track shows it is alive. */
  busy(): void;
  gone(): Promise<void>;
  /** Fade out and remove. Safe to call twice. */
  done(): void;
}

/**
 * Events for a portal SDK's own loading screen. DOM events, not a global, so a listener can be added before the
 * bundle runs. `progress` is 0..1 and never goes backwards; `partial` marks a stage still running.
 */
export const BOOT_PROGRESS_EVENT = 'esengine:bootprogress';
export const FIRST_FRAME_EVENT = 'esengine:firstframe';

/** Replace a failed game's loading screen with the original diagnostic. */
export function showBootError(error: unknown, doc: Document = document): void {
  const message = doc.createElement('pre');
  message.setAttribute('role', 'alert');
  message.style.cssText = 'color:#d65a5a;padding:20px;font:13px monospace;white-space:pre-wrap';
  message.textContent = error instanceof Error ? error.message : String(error);
  doc.body.replaceChildren(message);
}

/**
 * Drive the page's start screen and announce the boot. Always returns, even with no start screen, since a portal
 * may still want the events. `weights` overrides a stage's share for a host whose boot is shaped differently, such
 * as a page with everything inlined.
 */
export function attachSplash(doc: Document = document, weights: Partial<Record<BootStage, number>> = {}): Splash {
  const weightOf = (stage: BootStage): number => weights[stage] ?? BOOT_STAGES.find((s) => s.id === stage)?.weight ?? 0;
  const total = BOOT_STAGES.reduce((n, s) => n + weightOf(s.id), 0) || BOOT_TOTAL;
  const root = doc.getElementById(ROOT);
  const bar = root && doc.getElementById(BAR);
  const headless = /[?&]headless/.test(doc.defaultView?.location.search ?? '');
  const sincePage = typeof performance !== 'undefined' ? performance.now() : 0;
  const showUntil = Date.now() + Math.max(Number(root?.getAttribute('data-min-ms') ?? 0), headless ? 0 : Number(root?.getAttribute('data-ident-ms') ?? 0) - sincePage);
  let removed = !root?.hasAttribute('data-ident-ms');
  markIdentDone(removed);
  const waiting: (() => void)[] = [];
  const leave = (): void => {
    removed = true;
    markIdentDone(true);
    for (const resolve of waiting.splice(0)) resolve();
  };
  let done = 0;
  // What the bar shows, so a partial step never pulls it back.
  let shown = 0;
  let finished = false;
  const seen = new Set<BootStage>();
  const announce = (type: string, detail: unknown): void => {
    const view = doc.defaultView;
    if (view) view.dispatchEvent(new view.CustomEvent(type, { detail }));
  };
  const fade = (): void => {
    if (!root?.isConnected) { leave(); return; }
    root.classList.add('es-splash-gone');
    setTimeout(() => { root.remove(); leave(); }, Number(root.getAttribute('data-fade-ms') ?? SPLASH_FADE_MS));
  };
  // Never backwards. Returns whether the bar moved a whole percent, the only movement worth announcing.
  const show = (progress: number): boolean => {
    if (progress <= shown) return false;
    const was = Math.round(shown * 100);
    shown = progress;
    const now = Math.round(progress * 100);
    if (bar) bar.style.width = `${now}%`;
    return now > was;
  };
  return {
    within(stage, fraction) {
      if (seen.has(stage)) return;
      const partial = Math.max(0, Math.min(1, fraction)) * weightOf(stage);
      const progress = Math.min(1, (done + partial) / total);
      if (show(progress)) announce(BOOT_PROGRESS_EVENT, { stage, progress, partial: true });
    },
    reach(stage) {
      // Idempotent by stage: a retried leg must not push the bar past what finished.
      if (seen.has(stage)) return;
      seen.add(stage);
      done += weightOf(stage);
      const progress = Math.min(1, done / total);
      show(progress);
      announce(BOOT_PROGRESS_EVENT, { stage, progress });
    },
    busy() {
      if (finished || !root) return;
      root.classList.add('es-splash-busy');
    },
    gone() {
      return removed ? Promise.resolve() : new Promise((resolve) => { waiting.push(resolve); });
    },
    done() {
      if (finished) return;
      finished = true;
      show(1);
      announce(FIRST_FRAME_EVENT, {});
      // A very fast boot would otherwise flash the bar, which reads as a glitch.
      const wait = showUntil - Date.now();
      if (wait > 0) setTimeout(fade, wait);
      else fade();
    },
  };
}
