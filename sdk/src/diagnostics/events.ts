// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    events.ts
 * @brief   What a shipped game reports about going wrong, and why it is
 *          AGGREGATED before anyone sees it.
 *
 * A system that throws does it every frame, from every player at once; sent one by one that floods the sink and
 * buries the one distinct error. So the unit is the distinct error with a count.
 */

/** Where an event came from. Not a severity: what differs is who can act on it. */
export type DiagnosticKind =
    /**
     * Anything the engine logged as an error. One kind, because `source` (the log category or system name)
     * carries the split; recognizing a system throw by the logger's wording would break when it is rephrased.
     */
    | 'engine'
    /** Reached the host uncaught: `window.onerror`, `unhandledrejection`, `wx.onError`. */
    | 'unhandled'
    /** The frame after this one draws nothing. */
    | 'context-lost'
    /** The warning before the OS kills the process, the crash no report is ever sent for. */
    | 'memory'
    /** The game itself called `Diagnostics.report`. */
    | 'game';

export interface DiagnosticEvent {
    kind: DiagnosticKind;
    /** See {@link fingerprint}. */
    id: string;
    message: string;
    source?: string;
    stack?: string;
    count: number;
    /** Epoch ms. */
    firstAt: number;
    lastAt: number;
    /** The engine never puts anything identifying here, and neither should a game. */
    context?: Record<string, unknown>;
}

export interface DiagnosticReport {
    kind: DiagnosticKind;
    message: string;
    source?: string;
    /** Anything thrown; non-Errors are tolerated, since `throw 'nope'` is legal JS. */
    error?: unknown;
    context?: Record<string, unknown>;
}

/** No `instanceof`: an Error from a WeChat sub-context or an iframe fails it but still carries `stack`. */
export function stackOf(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const stack = (error as { stack?: unknown }).stack;
    return typeof stack === 'string' ? stack : undefined;
}

export function messageOf(error: unknown): string {
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object') {
        const message = (error as { message?: unknown }).message;
        if (typeof message === 'string') return message;
    }
    return String(error);
}

/**
 * Kind + source + message + the first stack frame. The message alone merges unrelated errors; the whole stack
 * splits one bug by caller. Numbers in the message are normalized away, so an entity id or frame count does not
 * make each occurrence a new problem.
 */
export function fingerprint(report: DiagnosticReport): string {
    const frame = firstFrame(stackOf(report.error));
    return [report.kind, report.source ?? '', normalize(report.message), frame].join('|');
}

const normalize = (message: string): string =>
    message.replace(/\b\d[\d.]*\b/g, '#').replace(/\s+/g, ' ').trim().slice(0, 200);

function firstFrame(stack: string | undefined): string {
    if (!stack) return '';
    for (const line of stack.split('\n')) {
        const trimmed = line.trim();
        // Only V8 puts an "Error: message" header first, so it is recognized rather than counted past.
        if (!trimmed || (!trimmed.startsWith('at ') && !trimmed.includes('@'))) continue;
        return trimmed.slice(0, 200);
    }
    return '';
}
