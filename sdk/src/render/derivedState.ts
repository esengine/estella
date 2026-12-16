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
 * Makes state and records what it read. A source read by state made inside is also read by the state around it: an outer cache
 * built from an inner one depends on what the inner one was made from.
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
 * Kept state that is made again when what it was made from changes. `make` returns the state; `release` frees the previous one
 * when it is made again or {@link Derived.release}d. An extra key (a size, a setting) that is not a source joins by `key`.
 */
export class Derived<T> {
    private value_: T | undefined;
    private inputs_: Inputs | null = null;
    private key_: unknown = undefined;
    private readonly make_: () => T;
    private readonly release_?: (value: T) => void;

    constructor(make: () => T, release?: (value: T) => void) {
        this.make_ = make;
        this.release_ = release;
    }

    /** The state, made again first when a source it read has moved, or when `key` differs from the last call's. */
    get(key?: unknown): T {
        if (this.inputs_ === null || this.key_ !== key || this.inputs_.stale()) {
            this.release();
            const made = tracked(this.make_);
            this.value_ = made.value;
            this.inputs_ = made.inputs;
            this.key_ = key;
        } else {
            // The state around this one depends on what this was made from, even when it was not made again now.
            joinOuter(this.inputs_.read);
        }
        return this.value_ as T;
    }

    /** The state if it is current, without making it. */
    peek(): T | undefined {
        return this.inputs_ !== null && !this.inputs_.stale() ? this.value_ : undefined;
    }

    /** Whether the state is missing or out of date. */
    stale(): boolean {
        return this.inputs_ === null || this.inputs_.stale();
    }

    /** What the current state was made from; null before it is made. */
    get inputs(): Inputs | null {
        return this.inputs_;
    }

    /** Frees the state; the next {@link Derived.get} makes it again. */
    release(): void {
        if (this.inputs_ !== null && this.release_) this.release_(this.value_ as T);
        this.value_ = undefined;
        this.inputs_ = null;
    }
}
