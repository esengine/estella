// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    bootStages.ts
 * @brief   The weighted stages a packaged game boots through.
 *
 * A web page's HTML start overlay and a mini-game host's loading indicator both
 * read this list, so they agree on how far along a boot is. Stages are weighted
 * because the engine binary and the first app are most of a cold start.
 */

/** A boot stage, in the order a host reaches them. */
export const BOOT_STAGES = [
    { id: 'config', weight: 4 },
    { id: 'scripts', weight: 6 },
    { id: 'manifest', weight: 4 },
    { id: 'scene', weight: 6 },
    { id: 'engine', weight: 40 },
    { id: 'app', weight: 22 },
    { id: 'assets', weight: 13 },
    { id: 'ready', weight: 5 },
] as const;

export type BootStage = (typeof BOOT_STAGES)[number]['id'];

/** Total weight, so a caller turns "stages finished" into a percentage. */
export const BOOT_TOTAL = BOOT_STAGES.reduce((n, s) => n + s.weight, 0);

/** How far along a boot is, having finished `done`, as a whole percent. */
export function bootPercent(done: readonly BootStage[]): number {
    const seen = new Set(done);
    const sum = BOOT_STAGES.filter((s) => seen.has(s.id)).reduce((n, s) => n + s.weight, 0);
    return Math.min(100, Math.round((sum / BOOT_TOTAL) * 100));
}

/** The global under which a mini-game entry with a start screen of its own leaves {@link BootSink}. */
export const BOOT_SINK_GLOBAL = '__estellaBoot';

/** Where the runtime reports a boot to a project's own start screen. */
export interface BootSink {
    /** The display canvas, when the entry already took it. */
    canvas?: unknown;
    /** 0..1. */
    report(progress: number): void;
    done(): void;
}

export function bootSink(): BootSink | undefined {
    const scope = (globalThis as { GameGlobal?: object }).GameGlobal ?? globalThis;
    return (scope as { [BOOT_SINK_GLOBAL]?: BootSink })[BOOT_SINK_GLOBAL];
}
