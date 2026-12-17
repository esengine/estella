// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Diagnostics.ts
 * @brief   What went wrong in a shipped game, aggregated — and deliberately
 *          not sent anywhere the game did not ask for.
 *
 * The engine never picks a destination: stacks carry file paths and messages carry whatever was interpolated,
 * so the sink is a function the game installs. With none, events still aggregate locally. A sink that throws is
 * caught and not logged, because this listens to the log and would report its own report forever.
 */
import { defineResource } from '../ecs/resource';
import {
    fingerprint, messageOf, stackOf,
    type DiagnosticEvent, type DiagnosticReport,
} from './events';

/**
 * Receives distinct events with counts, on the game's own thread. It should not block: a sink that awaits a
 * network round-trip inside the frame trades a bug report for a stutter.
 */
export type DiagnosticsSink = (events: readonly DiagnosticEvent[]) => void;

export interface DiagnosticsOptions {
    /**
     * Past this, new problems are dropped (see {@link DiagnosticsAPI.dropped}) while known ones keep counting.
     * The earliest are kept on purpose: in a cascade the first failure explains the rest, and an LRU would
     * evict the cause.
     */
    maxDistinct?: number;
    /** Zero delivers on the next frame, which is rarely what a network sink wants. */
    flushIntervalSec?: number;
}

const DEFAULTS = { maxDistinct: 64, flushIntervalSec: 10 };

export class DiagnosticsAPI {
    private events_ = new Map<string, DiagnosticEvent>();
    private sink_: DiagnosticsSink | null = null;
    private maxDistinct_: number;
    private flushInterval_: number;
    private sinceFlush_ = 0;
    private dropped_ = 0;
    /** Anything reported while a sink runs (including through the logger) is ignored instead of recursing. */
    private inSink_ = false;

    constructor(options: DiagnosticsOptions = {}) {
        this.maxDistinct_ = Math.max(1, options.maxDistinct ?? DEFAULTS.maxDistinct);
        this.flushInterval_ = Math.max(0, options.flushIntervalSec ?? DEFAULTS.flushIntervalSec);
    }

    /** A new sink receives what has already accumulated, so a game that installs one after boot keeps the boot. */
    setSink(sink: DiagnosticsSink | null): void {
        this.sink_ = sink;
        if (sink && this.events_.size > 0) this.flush();
    }

    /** Repeats of one already seen increment its count. */
    report(report: DiagnosticReport): void {
        if (this.inSink_) return;
        const id = fingerprint(report);
        const now = Date.now();
        const existing = this.events_.get(id);
        if (existing) {
            existing.count++;
            existing.lastAt = now;
            // The newest context is the state someone will try to reproduce.
            if (report.context) existing.context = report.context;
            return;
        }
        if (this.events_.size >= this.maxDistinct_) {
            this.dropped_++;
            return;
        }
        const event: DiagnosticEvent = {
            kind: report.kind,
            id,
            message: report.message,
            count: 1,
            firstAt: now,
            lastAt: now,
        };
        if (report.source) event.source = report.source;
        const stack = stackOf(report.error);
        if (stack) event.stack = stack;
        if (report.context) event.context = report.context;
        this.events_.set(id, event);
    }

    reportError(kind: DiagnosticReport['kind'], error: unknown, source?: string): void {
        this.report({ kind, message: messageOf(error), error, source });
    }

    /** Since the last flush, oldest first. */
    get events(): readonly DiagnosticEvent[] {
        return [...this.events_.values()];
    }

    /** New problems not tracked because {@link DiagnosticsOptions.maxDistinct} was reached; non-zero means the
     *  report is incomplete. */
    get dropped(): number {
        return this.dropped_;
    }

    /** Clears even with no sink, so a game that never installs one does not accumulate forever. */
    flush(): void {
        this.sinceFlush_ = 0;
        if (this.events_.size === 0) return;
        const batch = [...this.events_.values()];
        this.events_.clear();
        this.dropped_ = 0;
        const sink = this.sink_;
        if (!sink) return;
        this.inSink_ = true;
        try {
            sink(batch);
        } catch {
            // Reporting it would report into the thing that just broke.
        } finally {
            this.inSink_ = false;
        }
    }

    /** Driven by the plugin's system, not a timer, so a background tab or suspended mini-game does not flush. */
    tick(deltaSeconds: number): void {
        if (this.events_.size === 0) return;
        this.sinceFlush_ += deltaSeconds;
        if (this.sinceFlush_ >= this.flushInterval_) this.flush();
    }

    clear(): void {
        this.events_.clear();
        this.dropped_ = 0;
        this.sinceFlush_ = 0;
    }
}

export const Diagnostics = defineResource<DiagnosticsAPI>(null!, 'Diagnostics');
