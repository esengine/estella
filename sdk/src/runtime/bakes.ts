// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    bakes.ts
 * @brief   Work the engine spreads over frames (terrain wear, water bakes, pages), the frame's shared budget, and progress.
 *
 * Jobs are generators that yield progress and are stepped while the frame can spare time; the editor's status bar and a
 * loading screen read {@link Bakes.active}. Jobs and work stepped elsewhere spend one budget. Jobs run first, but leave half
 * when the rest starved last frame. The rest is split equally among owners (`hasTime(owner)`), so the first asker cannot
 * starve the others. Work the player would see missing (`urge`) raises the budget by `priorityExtraMs`. This budget covers
 * only the main thread's part; workers are not slowed by it.
 */
import type { App } from '../app/app';
import { defineResource } from '../ecs/resource';
import { defineSystem, Schedule } from '../ecs/system';
import { setMainThreadGate, type MainThreadGate } from './jobs';

/** One piece of work in hand: what it is and how far along, 0 to 1. */
export interface BakeProgress {
    readonly label: string;
    readonly progress: number;
}

/** A job: yields its progress (0 to 1) whenever it may be paused, and returns what it made. */
export type WorkJob<T> = Generator<number, T, void>;

/** Yielded while a job's work runs on a worker: no more turns this frame, since stepping again would only spin. */
export const elsewhere = (progress: number): number => -1 - Math.min(Math.max(progress, 0), 1);

interface Running {
    label: string;
    progress: number;
    job: WorkJob<unknown>;
    done: (value: unknown) => void;
    fail: (error: unknown) => void;
}

/** The owner for callers that name none; they all share one turn. */
const SHARED = {};

/** The jobs an App is running. Read {@link Bakes.active} for what to show. */
export class Bakes implements MainThreadGate {
    /** Milliseconds per frame for all work spread over frames. */
    budgetMs = 8;
    /** Extra milliseconds while urgent work is outstanding (see `urge`). */
    priorityExtraMs = 12;
    /** What remains this frame for work stepped elsewhere. */
    private left_ = 0;
    /** Owners that asked this frame or the one before, in first-ask order. */
    private readonly turns_ = new Map<object, { start: number; last: number; allowance: number }>();
    private waiting_ = new Set<object>();
    private open_: { start: number; last: number; allowance: number } | null = null;
    private readonly piece_ = new WeakMap<object, number>();
    private readonly urgent_ = new Set<object>();
    private clock_: () => number = () => performance.now();
    private starved_ = false;
    private starvedBefore_ = false;
    private readonly running_ = new Set<Running>();
    private readonly marks_ = new Map<object, { label: string; progress: number }>();
    private readonly holds_ = new Set<object>();
    private gates_: Array<{ owner: object; open: () => void }> = [];
    private gateCost_ = 0;
    private lastGate_: { at: number; frame: number } | null = null;
    private frame_ = 0;
    private steppedAt_ = -Infinity;

    constructor(private readonly lifetime_?: AbortSignal) {}

    /** @internal An App can replace the frame budget once the previous run has ended. */
    get ownerEnded(): boolean { return this.lifetime_?.aborted ?? false; }

    /**
     * Waits for a turn inside a frame's budget, for non-job work resuming from a callback (a fetch), so several answers in
     * one task do not make one long frame. Each frame gives as many turns as fit, and at least one. Urgent owners pass at
     * once; `release` lets an owner's waiting turns through.
     */
    turn(owner: object = SHARED): Promise<void> {
        const now = this.clock_();
        // The time since the last turn, if still in its frame, is what one piece costs.
        if (this.lastGate_ && this.lastGate_.frame === this.frame_) {
            const piece = now - this.lastGate_.at;
            this.gateCost_ = Math.max(piece, this.gateCost_ * 0.9);
            this.lastGate_ = null;
        }
        if (this.urgent_.has(owner)) return Promise.resolve();
        return new Promise<void>((open) => { this.gates_.push({ owner, open }); });
    }

    /** Whether a frame was stepped in the last quarter second; otherwise (paused, hidden, quit) a turn would never come. */
    stepping(): boolean {
        return !this.ownerEnded && this.clock_() - this.steppedAt_ < 250;
    }

    release(owner: object): void {
        const kept: typeof this.gates_ = [];
        for (const gate of this.gates_) {
            if (gate.owner === owner) gate.open();
            else kept.push(gate);
        }
        this.gates_ = kept;
    }

    get waiting(): number {
        return this.gates_.length;
    }

    /** Gives this frame's turns in order: as many as fit, and at least one. */
    private openGates_(now: () => number, left: number): void {
        let given = 0;
        while (this.gates_.length > 0) {
            if (given > 0 && (given + 1) * Math.max(this.gateCost_, 0.25) > left) break;
            const gate = this.gates_.shift()!;
            gate.open();
            given++;
        }
        if (given > 0) {
            this.lastGate_ = { at: now(), frame: this.frame_ };
            this.left_ -= given * this.gateCost_;
        }
    }

    /**
     * Pauses the App while `owner`'s work finishes, still stepping the jobs, so a world that cannot keep up stops the game
     * rather than showing a hole. Say false when done. A pause the game asked for does not step the jobs.
     */
    hold(owner: object, held: boolean): void {
        if (held) this.holds_.add(owner);
        else this.holds_.delete(owner);
    }

    get holding(): boolean {
        return this.holds_.size > 0;
    }

    /**
     * Runs `job` over the frames to come, under `label`; the promise is what it returns. A job that is cancelled (see `cancel`)
     * never settles.
     */
    run<T>(label: string, job: WorkJob<T>): { done: Promise<T>; cancel: () => void; finish: () => void } {
        let entry!: Running;
        const done = new Promise<T>((resolve, reject) => {
            entry = { label, progress: 0, job, done: resolve as (v: unknown) => void, fail: reject };
        });
        this.running_.add(entry);
        return {
            done,
            cancel: () => { this.running_.delete(entry); },
            // Runs the rest now, for work that can no longer wait for frames (the player is upon it, or frames stopped).
            finish: () => {
                if (!this.running_.delete(entry)) return;
                try {
                    for (;;) {
                        const next = entry.job.next();
                        if (next.done) { entry.done(next.value); return; }
                        // Waiting on a worker: nothing here can finish it, so it returns to the frames.
                        if (next.value < 0) { this.running_.add(entry); return; }
                    }
                } catch (e) {
                    entry.fail(e);
                }
            },
        };
    }

    /** Lists work stepped elsewhere under `label` while `progress` < 1; a later mark by `owner` replaces it. */
    mark(owner: object, label: string, progress: number): void {
        if (progress >= 1) this.marks_.delete(owner);
        else this.marks_.set(owner, { label, progress: Math.max(0, progress) });
    }

    clear(owner: object): void {
        this.marks_.delete(owner);
        this.urgent_.delete(owner);
    }

    get active(): BakeProgress[] {
        const out: BakeProgress[] = [];
        for (const r of this.running_) out.push({ label: r.label, progress: r.progress });
        for (const m of this.marks_.values()) out.push({ label: m.label, progress: m.progress });
        return out;
    }

    /**
     * Whether `owner`'s work stepped elsewhere may go on this frame. A no is remembered, so the jobs leave more next frame.
     * An owner's first ask in a frame gets what is left divided among it and last frame's askers still to come.
     */
    hasTime(owner: object = SHARED): boolean {
        const now = this.clock_();
        let turn = this.turns_.get(owner);
        if (!turn) {
            if (this.open_) this.left_ -= this.open_.last - this.open_.start;
            this.waiting_.delete(owner);
            turn = { start: now, last: now, allowance: Math.max(0, this.left_) / (this.waiting_.size + 1) };
            this.turns_.set(owner, turn);
            this.open_ = turn;
        }
        else {
            // No piece starts that would overrun the owner's part. The piece cost is the longest lately, decaying slowly,
            // not the mean: pieces vary (8 ms of grass, an empty chunk at 0), and a mean lets the next full one overrun.
            const piece = now - turn.last;
            const known = this.piece_.get(owner);
            this.piece_.set(owner, known === undefined ? piece : Math.max(piece, known * 0.9));
        }
        const first = turn.last === turn.start && now === turn.start;
        turn.last = now;
        // The first piece of a turn is always given, or a part smaller than one piece would never progress.
        if (first ? turn.allowance > 0 : now - turn.start + (this.piece_.get(owner) ?? 0) <= turn.allowance) return true;
        this.starved_ = true;
        return false;
    }

    /**
     * Marks `owner`'s remaining work as visible to the player if missing (the chunk they stand in). While any owner is urgent
     * the budget grows by `priorityExtraMs`. Say false when done.
     */
    urge(owner: object, urgent: boolean): void {
        if (urgent) {
            this.urgent_.add(owner);
            this.release(owner);
        } else this.urgent_.delete(owner);
    }

    /** What a loading screen waits for. */
    get urgent(): boolean {
        return this.urgent_.size > 0;
    }

    get frameBudgetMs(): number {
        return this.budgetMs + (this.urgent_.size > 0 ? this.priorityExtraMs : 0);
    }

    /** Starts the frame's budget and steps the jobs for their part of it, oldest first. */
    step(now: () => number = () => performance.now()): void {
        this.clock_ = now;
        this.frame_++;
        this.steppedAt_ = now();
        this.starvedBefore_ = this.starved_;
        this.starved_ = false;
        const start = now();
        const budget = this.frameBudgetMs;
        // Last frame's askers are expected again; each part is sized by how many are still to come.
        this.waiting_ = new Set(this.turns_.keys());
        this.turns_.clear();
        this.open_ = null;
        this.left_ = budget;
        if (this.running_.size === 0) {
            this.openGates_(now, budget / (this.starvedBefore_ ? 2 : 1));
            return;
        }
        this.advanceUntil_(start + (this.starvedBefore_ ? budget / 2 : budget), now);
        this.left_ = budget - (now() - start);
        this.openGates_(now, Math.max(0, this.left_));
    }

    /**
     * Advances queued jobs between loading-screen draws for at most `budgetMs` plus one indivisible step, leaving
     * the frame's gates, priority and budget intact. Call from a host task, never from a job.
     */
    advanceJobs(budgetMs: number, now: () => number = () => performance.now()): void {
        if (!(budgetMs > 0) || !Number.isFinite(budgetMs) || this.ownerEnded || !this.running_.size) return;
        this.advanceUntil_(now() + budgetMs, now);
    }

    private advanceUntil_(end: number, now: () => number): void {
        for (const r of [...this.running_]) {
            // Every job advances at least once a frame, so a long one cannot starve those behind it.
            do {
                let next: IteratorResult<number, unknown>;
                try {
                    next = r.job.next();
                } catch (e) {
                    this.running_.delete(r);
                    r.fail(e);
                    break;
                }
                if (next.done) {
                    this.running_.delete(r);
                    r.done(next.value);
                    break;
                }
                if (next.value < 0) { r.progress = -1 - next.value; break; }
                r.progress = Math.min(Math.max(next.value, 0), 1);
            } while (now() < end);
            if (now() >= end) break;
        }
    }
}

/** The resource; {@link bakesOf} installs it where it is missing. @experimental */
export const BakesRes = defineResource<Bakes>(new Bakes(), 'Bakes');

/** The App's jobs, installed with their stepping system on first use. */
export function bakesOf(app: App): Bakes {
    if (app.hasResource(BakesRes)) {
        const current = app.getResource(BakesRes);
        if (!current.ownerEnded) return current;
    }
    const bakes = new Bakes(app.signal);
    let restoreGate: (() => void) | undefined;
    // Its own plugin so a gated plugin's build cannot gate the App's jobs.
    app.addPlugin({ name: 'bakes', build: () => {
        app.insertResource(BakesRes, bakes);
        // Main-thread fallbacks for worker jobs wait their turn in this App's budget.
        restoreGate = setMainThreadGate(bakes);
        // Steps through a pause only while something holds the game.
        app.addSystemToSchedule(Schedule.PreUpdate, defineSystem([], () => {
            if (app.isPaused() && !bakes.holding) return;
            bakes.step();
        }, { name: 'BakeSystem', runWhenPaused: true }));
    }, cleanup: () => restoreGate?.() });
    return app.getResource(BakesRes);
}

/** Runs a job to its end at once, for a caller with no frames to spread it over (a test, a tool). */
export function finish<T>(job: WorkJob<T>): T {
    for (;;) {
        const next = job.next();
        if (next.done) return next.value;
    }
}
