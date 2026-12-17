// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    jobs.ts
 * @brief   Work done on workers where the host has them, and in turns of the frame's budget where it does not.
 *
 * Hosts start workers their own way ({@link setJobWorkerFactory}); the default uses browser workers from script text.
 * Without workers, {@link createJobs} runs each job here, waiting for a turn in the frame's budget ({@link setMainThreadGate},
 * the App's `Bakes`), one turn per {@link WorkJob} piece, so a weak host never does every job in one frame.
 * {@link createJobPool} is the workers alone, null where there are none. `affinity` (modulo pool size) routes jobs that
 * share worker state to one worker; a negative affinity picks the least busy.
 */
import type { WorkJob } from './bakes';

/** What a pool needs of a worker: a browser `Worker` is one, and a host with workers of its own kind wraps them as one. */
export interface JobWorker {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    terminate(): void;
    onmessage: ((e: { data: unknown }) => void) | null;
    onerror: ((e: { message?: string }) => void) | null;
}

/**
 * Starts up to `count` workers running `script`, or null where this host has none. `name` (`plan`, `basis`, …) is for hosts
 * that package workers as named files. A host may start fewer (a mini-game host allows one).
 */
export type JobWorkerFactory = (script: string, name: string, count: number) => JobWorker[] | null;

/** Browser workers from a script's text. */
const textWorkers: JobWorkerFactory = (script, _name, count) => {
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function') return null;
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    const started: JobWorker[] = [];
    try {
        for (let i = 0; i < count; i++) started.push(new Worker(url) as unknown as JobWorker);
    } catch (e) {
        for (const w of started) w.terminate();
        // A host may refuse blob workers by policy.
        if (started.length === 0) return null;
        throw e;
    } finally {
        URL.revokeObjectURL(url);
    }
    return started;
};

let workerFactory: JobWorkerFactory = textWorkers;

/** Says how this host starts workers; null restores the default. Pools already started keep theirs. */
export function setJobWorkerFactory(factory: JobWorkerFactory | null): void {
    workerFactory = factory ?? textWorkers;
}

/** A job lost through no fault of its own: the worker failed, or the pool was stopped. */
export class JobWorkerLost extends Error {
    constructor(message: string, readonly reason: 'failed' | 'disposed') {
        super(message);
        this.name = 'JobWorkerLost';
    }
}

export interface JobPool {
    readonly size: number;
    /** How many jobs are out, and how many have been answered. */
    readonly inFlight: number;
    readonly done: number;
    /**
     * Sends `message` to the worker `affinity` names and answers its reply; rejects with its error, or {@link JobWorkerLost}.
     * Each worker holds a few jobs and the rest queue here, `urgent` ones first, so the ground under the eye never waits
     * behind distant plants.
     */
    run<T>(affinity: number, message: Record<string, unknown>, transfer?: Transferable[], urgent?: boolean): Promise<T>;
    dispose(): void;
}

/** What a pool may be told besides its script. */
export interface JobPoolOptions {
    /** Which script it is, for a host that packages workers by name. */
    name?: string;
    /** Sent to each worker before any job (a module to instantiate); called per worker so each gets its own copy. */
    greet?: () => { message: Record<string, unknown>; transfer?: Transferable[] };
}

/**
 * With eight cores or fewer (phones: unequal cores that all heat the device), the cores beyond main and render, at most four.
 * Larger machines get half their cores, at most eight, since four could not keep ground up with fast flight.
 */
export function defaultWorkerCount(): number {
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency ?? 2 : 2;
    return cores <= 8 ? Math.max(1, Math.min(4, cores - 2)) : Math.min(8, Math.floor(cores / 2));
}

/**
 * Splits a shared pool: ground under the eye gets the first half of the workers, everything else the second, `key` choosing
 * within. Otherwise planet ground pages waited behind plant layout. A pool of one serves both.
 */
export function workerLane(pool: Pick<JobPool, 'size'>, key: number, ground: boolean): number {
    const half = pool.size >> 1, k = Math.abs(Math.trunc(key));
    if (half === 0) return 0;
    return ground ? k % half : half + k % (pool.size - half);
}

/**
 * Starts a pool of workers running `script`, or answers null where this host has none.
 *
 * A worker answers `{ id, result }` or `{ id, error }`; one that can do no job at all (its module would not start) answers `{ id, error,
 * lost: true }`, and the pool is then treated as failed, as when a worker throws outside a job.
 */
export function createJobPool(script: string, size = defaultWorkerCount(), options: JobPoolOptions = {}): JobPool | null {
    const workers = workerFactory(script, options.name ?? 'jobs', Math.max(1, size));
    if (!workers || workers.length === 0) return null;
    interface Waiting { id: number; message: Record<string, unknown>; transfer: Transferable[] }
    // Each worker holds a few jobs, not one: answers are read between frames, so a single job would leave it idle the rest of the frame.
    const AT_ONCE = 3;
    const lines: { urgent: Waiting[]; rest: Waiting[]; busy: number }[] = workers.map(() => ({ urgent: [], rest: [], busy: 0 }));
    const next = (i: number): void => {
        const line = lines[i]!;
        while (line.busy < AT_ONCE) {
            const job = line.urgent.shift() ?? line.rest.shift();
            if (!job) return;
            line.busy++;
            workers[i]!.postMessage({ ...job.message, id: job.id }, job.transfer);
        }
    };
    const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
    let nextId = 1, inFlight = 0, done = 0, dead = false;
    const fail = (e: Error): void => {
        for (const p of pending.values()) p.reject(e);
        pending.clear();
        inFlight = 0;
        for (const line of lines) { line.urgent.length = 0; line.rest.length = 0; line.busy = 0; }
    };
    const lose = (why: string): void => {
        dead = true;
        fail(new JobWorkerLost(`a job worker failed: ${why}`, 'failed'));
    };
    workers.forEach((w, i) => {
        w.onmessage = (e) => {
            const data = e.data as { id: number; result?: unknown; error?: string; lost?: boolean };
            if (data.lost) { lose(data.error ?? 'it cannot do jobs'); return; }
            lines[i]!.busy = Math.max(0, lines[i]!.busy - 1);
            next(i);
            const p = pending.get(data.id);
            if (!p) return;
            pending.delete(data.id);
            inFlight--; done++;
            if (data.error !== undefined) p.reject(new Error(data.error)); else p.resolve(data.result);
        };
        // A worker whose script fails to start never answers; without this its jobs wait forever.
        w.onerror = (e) => lose(e.message || 'the worker stopped');
        if (options.greet) {
            const hello = options.greet();
            w.postMessage(hello.message, hello.transfer ?? []);
        }
    });
    const idlest = (): number => {
        let best = 0, least = Infinity;
        lines.forEach((l, i) => {
            const load = l.busy + l.urgent.length + l.rest.length;
            if (load < least) { least = load; best = i; }
        });
        return best;
    };
    return {
        size: workers.length,
        get inFlight() { return inFlight; },
        get done() { return done; },
        run<T>(affinity: number, message: Record<string, unknown>, transfer: Transferable[] = [], urgent = false): Promise<T> {
            if (dead) return Promise.reject(new JobWorkerLost('the job workers have stopped', 'failed'));
            const id = nextId++;
            return new Promise<T>((resolve, reject) => {
                pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
                inFlight++;
                const i = affinity < 0 ? idlest() : affinity % workers.length;
                (urgent ? lines[i]!.urgent : lines[i]!.rest).push({ id, message, transfer });
                next(i);
            });
        },
        dispose() {
            for (const w of workers) w.terminate();
            dead = true;
            fail(new JobWorkerLost('the job pool was disposed', 'disposed'));
        },
    };
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The main thread's turns
// ---------------------------------------------------------------------------------------------------------------------------------------

/** The frame's budget as main-thread jobs see it: the App's `Bakes`, where they are one more owner, not a second budget. */
export interface MainThreadGate {
    /** Answers when `owner` may run work inside a frame's budget (the next frame's, when this one is spent). */
    turn(owner: object): Promise<void>;
    /** Whether `owner` may run one more piece this frame; asking before each piece is also how piece cost is learned. */
    hasTime(owner: object): boolean;
    /** Whether frames are being stepped now; when they are not (paused, hidden, quit) a turn would never come. */
    stepping(): boolean;
}

let gate: MainThreadGate | null = null;

/** Sets the budget main-thread jobs wait in; returns a restore. Without one (tools, tests) a job runs one piece per task. */
export function setMainThreadGate(next: MainThreadGate | null): () => void {
    const before = gate;
    gate = next;
    drain();
    return () => {
        if (gate === next) {
            gate = before;
            drain();
        }
    };
}

/** A job waits at most this for a turn, so frames that stop after it asked cannot strand it. */
const TURN_WAIT_MS = 250;

/** Main-thread job cost per piece, which checks hold against the frame's budget. */
export interface MainThreadJobStats {
    pieces: number;
    totalMs: number;
    longestMs: number;
    /** The `name` of the jobs whose piece was longest. */
    longestName: string;
}

const stats: MainThreadJobStats = { pieces: 0, totalMs: 0, longestMs: 0, longestName: '' };

export function mainThreadJobStats(): Readonly<MainThreadJobStats> {
    return { ...stats };
}

export function resetMainThreadJobStats(): void {
    stats.pieces = 0; stats.totalMs = 0; stats.longestMs = 0; stats.longestName = '';
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function isWorkJob(v: unknown): v is WorkJob<unknown> {
    return typeof v === 'object' && v !== null && typeof (v as { next?: unknown }).next === 'function'
        && typeof (v as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function';
}

/** A piece waiting to run here: the job's first call, or the next step of a job of many pieces. */
interface Piece {
    name: string;
    run: () => void;
}

/** One line for every kind of job: separate lines would each get a guaranteed first piece per frame. */
const urgentLine: Piece[] = [];
const line: Piece[] = [];
const HERE = {};
let draining = false;

function enqueue(piece: Piece, urgent: boolean): void {
    (urgent ? urgentLine : line).push(piece);
    drain();
}

function waitForTurn(g: MainThreadGate): Promise<void> {
    if (!g.stepping()) return new Promise((go) => setTimeout(go, 0));
    return new Promise<void>((go) => {
        let open = true;
        const timer = setTimeout(() => {
            if (open) {
                open = false;
                go();
            }
        }, TURN_WAIT_MS);
        void g.turn(HERE).then(() => {
            if (open) {
                open = false;
                clearTimeout(timer);
                go();
            }
        });
    });
}

function drain(): void {
    if (draining) return;
    draining = true;
    void (async () => {
        try {
            // A job never runs inside the call that asked for it.
            await new Promise((go) => setTimeout(go, 0));
            // A granted or timed-out turn runs the next piece regardless: if frames stopped, the spent frame would refuse it forever.
            let given = false;
            while (urgentLine.length + line.length > 0) {
                const g = gate;
                if (g && g.stepping()) {
                    // Asked even after a turn: it opens this frame's account and measures piece cost.
                    const room = g.hasTime(HERE);
                    if (!room && !given) { await waitForTurn(g); given = true; continue; }
                }
                given = false;
                const piece = (urgentLine.shift() ?? line.shift())!;
                const start = now();
                piece.run();
                const ms = now() - start;
                stats.pieces++;
                stats.totalMs += ms;
                if (ms > stats.longestMs) { stats.longestMs = ms; stats.longestName = piece.name; }
                // Without frames, one piece per task so the host stays responsive.
                if (!g || !g.stepping()) await new Promise((go) => setTimeout(go, 0));
            }
        } finally {
            draining = false;
        }
    })();
}

/** Runs `here(message)` on this thread, one piece per turn of the frame's budget. */
function doHere<M, R>(name: string, here: (message: M) => R | Promise<R> | WorkJob<R>, message: M, urgent: boolean): Promise<R> {
    return new Promise<R>((resolve, reject) => {
        const stepOf = (job: WorkJob<R>): Piece => ({
            name,
            run: () => {
                try {
                    const step = job.next();
                    if (step.done) resolve(step.value as R);
                    else enqueue(stepOf(job), urgent);
                } catch (e) { reject(e); }
            },
        });
        enqueue({
            name,
            run: () => {
                try {
                    const made = here(message);
                    if (isWorkJob(made)) enqueue(stepOf(made as WorkJob<R>), urgent);
                    else Promise.resolve(made).then(resolve, reject);
                } catch (e) { reject(e); }
            },
        }, urgent);
    });
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Jobs: on workers, or here in turns
// ---------------------------------------------------------------------------------------------------------------------------------------

export interface JobsOptions<M extends object, R> {
    /** The worker name for hosts that package workers by name, and the label piece cost is reported under. */
    name: string;
    /** The worker's script; none, and every job is done here. */
    script?: string | null;
    size?: number;
    greet?: JobPoolOptions['greet'];
    /**
     * Runs a job on this thread: no workers, workers failed, or the worker deferred it (`doHere`). A generator gets a turn per piece.
     */
    here: (message: M) => R | Promise<R> | WorkJob<R>;
    /** Whether an error a worker answered means "do it here" rather than "this job is wrong". */
    doHere?: (error: Error) => boolean;
    /** Called once, when the workers fail and all later jobs run here. */
    onLost?: (error: JobWorkerLost) => void;
}

export interface Jobs<M extends object, R> {
    readonly onWorkers: boolean;
    /** A job whose `transfer` buffers went to a failed worker cannot be redone here and rejects with {@link JobWorkerLost}. */
    run(message: M, options?: { affinity?: number; transfer?: Transferable[]; urgent?: boolean }): Promise<R>;
    /** Jobs still out, and every later one, reject with {@link JobWorkerLost} (`disposed`). */
    dispose(): void;
}

export function createJobs<M extends object, R>(options: JobsOptions<M, R>): Jobs<M, R> {
    let pool = options.script ? createJobPool(options.script, options.size, { name: options.name, greet: options.greet }) : null;
    let disposed = false;
    return {
        get onWorkers() { return pool !== null; },
        async run(message, o = {}) {
            if (disposed) throw new JobWorkerLost('the jobs were disposed', 'disposed');
            const p = pool;
            if (p) {
                try {
                    return await p.run<R>(o.affinity ?? -1, message as Record<string, unknown>, o.transfer, o.urgent);
                } catch (e) {
                    if (e instanceof JobWorkerLost) {
                        if (e.reason === 'disposed' || disposed) throw e;
                        if (pool === p) {
                            pool = null;
                            p.dispose();
                            options.onLost?.(e);
                        }
                        if (o.transfer?.length) throw e;
                    } else if (!(e instanceof Error && options.doHere?.(e))) throw e;
                }
            }
            return doHere(options.name, options.here, message, o.urgent ?? false);
        },
        dispose() {
            disposed = true;
            pool?.dispose();
            pool = null;
        },
    };
}
