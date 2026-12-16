// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    derivedState.ts
 * @brief   What kept render state was made from, so that it knows when it is out of date.
 *
 * @details A source is something kept state can be made from that changes: the GPU device, the render origin, a texture's
 *          content. Each has a revision that moves whenever it does. State made inside {@link tracked} records every source
 *          read while it was made, with its revision then, and is stale once any of them has moved.
 *
 *          The sources are read by the calls that use them: creating a render target reads the device, `renderOrigin()` reads
 *          the origin. A cache that makes its state through those calls has named its inputs by making it, and cannot leave one
 *          out. A source that no call reads (an input of the caller's own) is named with {@link readSource}.
 *
 *          A cache uses one of two things, and nothing else: {@link Derived} for state it makes and frees itself, {@link Stamp} for
 *          work it did into something it keeps (content drawn, bytes uploaded, a refusal remembered). tools/check-derived-state.mjs
 *          refuses a device generation compared by hand.
 *
 *          A cache that moves what it kept to a new render origin (a history reprojected by the step between two origins) keeps the
 *          origin's value; one that is simply out of date once the origin moves uses a Stamp. A texture's content is a source too
 *          (textureSource.ts): a key built from a texture's handle folds its revision.
 */

/** Something kept state can be made from: a revision that moves whenever it changes. */
export interface Source {
    /** What the source is, as a person reads it: "GPU device", "render origin". */
    readonly name: string;
    /** A number that differs from every earlier one once the source has changed. */
    revision(): number;
}

/** A source whose revision moves when its owner says it changed. */
export interface CountedSource extends Source {
    /** Says the source changed. */
    bump(): void;
}

/** A source read through `revision`, such as a counter the engine keeps. */
export function defineSource(name: string, revision: () => number): Source {
    return { name, revision };
}

/** A source with its own counter, moved by {@link CountedSource.bump}. */
export function countedSource(name: string): CountedSource {
    let revision = 0;
    return { name, revision: () => revision, bump: () => { revision++; } };
}

/** The sources read by the state being made now, innermost last. */
const scopes: Map<Source, number>[] = [];

/**
 * Records that the state being made reads `source`. Outside {@link tracked} it does nothing, so a call that reads a source can say
 * so whether or not anyone keeps what it returns.
 */
export function readSource(source: Source): void {
    const scope = scopes[scopes.length - 1];
    if (scope && !scope.has(source)) scope.set(source, source.revision());
}

/** The sources some state was made from, each with its revision then. */
export class Inputs {
    private readonly read_: ReadonlyMap<Source, number>;

    constructor(read: ReadonlyMap<Source, number> = new Map()) {
        this.read_ = read;
    }

    /** @internal Records `source` at its revision now, once. */
    add(source: Source): void {
        const read = this.read_ as Map<Source, number>;
        if (!read.has(source)) read.set(source, source.revision());
    }

    /** @internal Each source with the revision it had. */
    get read(): ReadonlyMap<Source, number> {
        return this.read_;
    }

    /** Whether any source has moved since. */
    stale(): boolean {
        for (const [source, revision] of this.read_) if (source.revision() !== revision) return true;
        return false;
    }

    /** The names of the sources that have moved since, for a report of why state was made again. */
    changed(): string[] {
        const names: string[] = [];
        for (const [source, revision] of this.read_) if (source.revision() !== revision) names.push(source.name);
        return names;
    }

    /** Whether the state read `source`. */
    reads(source: Source): boolean {
        return this.read_.has(source);
    }

    /** The names of every source read. */
    get names(): string[] {
        return [...this.read_.keys()].map((s) => s.name);
    }
}

/**
 * @internal The scope Stamp and Derived make their state in; a cache uses those two, not this. Runs `make` and returns what it read.
 * A source read by state made inside is also read by the state around it: an outer cache built from an inner one depends on what
 * the inner one was made from.
 */
export function tracked<T>(make: () => T): { value: T; inputs: Inputs } {
    const scope = new Map<Source, number>();
    scopes.push(scope);
    let value: T;
    try {
        value = make();
    } finally {
        scopes.pop();
    }
    joinOuter(scope);
    return { value, inputs: new Inputs(scope) };
}

/** Adds what inner state read to the state being made around it. */
function joinOuter(read: ReadonlyMap<Source, number>): void {
    const outer = scopes[scopes.length - 1];
    if (outer) for (const [source, revision] of read) if (!outer.has(source)) outer.set(source, revision);
}

/**
 * What something done rested on: content drawn into a kept target, bytes uploaded, a refusal remembered. {@link Stamp.take} does it
 * and records the sources it read; {@link Stamp.current} says whether none has moved since. One of the two ways kept render state
 * knows it is out of date; the other is {@link Derived}, for state the cache makes and frees itself.
 */
export class Stamp {
    private inputs_: Inputs | null = null;

    /** Does `done` and records what it read as what this now rests on. Returns what `done` returns. */
    take<T>(done: () => T): T {
        const made = tracked(done);
        this.inputs_ = made.inputs;
        return made.value;
    }

    /** Records `sources` as what this now rests on, for work that no call reading them was part of. */
    takeSources(...sources: Source[]): void {
        this.take(() => { for (const source of sources) readSource(source); });
    }

    /** Starts it over with nothing read, for work that reads its sources over time (an asynchronous load): see {@link Stamp.add}. */
    open(): void {
        this.inputs_ = new Inputs(new Map());
    }

    /** Adds `source`, at its revision now, to what this rests on. Opens it first if it was never taken. */
    add(source: Source): void {
        if (this.inputs_ === null) this.open();
        this.inputs_!.add(source);
    }

    /** Whether it was taken and none of what it rested on has moved since. */
    current(): boolean {
        return this.inputs_ !== null && !this.inputs_.stale();
    }

    /** Forgets it: {@link Stamp.current} is false until it is taken again. */
    clear(): void {
        this.inputs_ = null;
    }

    /** The names of the sources that moved since it was taken, for a report of why the work is done again. */
    changed(): string[] {
        return this.inputs_?.changed() ?? [];
    }

    /** What it rested on; null before it is taken. */
    get inputs(): Inputs | null {
        return this.inputs_;
    }
}

/**
 * Kept state the cache makes and frees itself: a render target, a program, a buffer. `make` returns it, or null when it could not
 * be made now (asked again at the next get); `release` frees a made one when it is made again or released. A parameter that is
 * not a source (a size, a setting) is the `key` of {@link Derived.get}, handed to `make`; another key makes it again.
 */
export class Derived<T, K = undefined> {
    private value_: T | undefined;
    private readonly stamp_ = new Stamp();
    private key_: K | undefined = undefined;
    private readonly make_: (key: K) => T;
    private readonly release_?: (value: NonNullable<T>) => void;

    constructor(make: (key: K) => T, release?: (value: NonNullable<T>) => void) {
        this.make_ = make;
        this.release_ = release;
    }

    /** The state, made again first when a source it read has moved or `key` differs from the last call's. */
    get(...[key]: K extends undefined ? [] : [K]): T {
        if (this.value_ === null || !this.stamp_.current() || !Object.is(this.key_, key)) {
            this.release();
            this.value_ = this.stamp_.take(() => this.make_(key as K));
            this.key_ = key;
        } else {
            // The state around this one depends on what this was made from, even when it was not made again now.
            joinOuter(this.stamp_.inputs!.read);
        }
        return this.value_ as T;
    }

    /** The state if it is current, without making it. */
    peek(): T | undefined {
        return this.stamp_.current() ? this.value_ : undefined;
    }

    /** Whether the state is missing or out of date. */
    stale(): boolean {
        return !this.stamp_.current();
    }

    /** What the current state was made from; null before it is made. */
    get inputs(): Inputs | null {
        return this.stamp_.inputs;
    }

    /** Frees the state; the next {@link Derived.get} makes it again. */
    release(): void {
        if (this.stamp_.inputs !== null && this.release_ && this.value_ !== null && this.value_ !== undefined) this.release_(this.value_ as NonNullable<T>);
        this.value_ = undefined;
        this.stamp_.clear();
    }
}
