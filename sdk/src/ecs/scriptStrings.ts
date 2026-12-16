// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    scriptStrings.ts
 * @brief   The text behind the string ids script pools store.
 * @details A pooled string field holds `stringId(text)` in its f64 slot, which
 *          is what a compiled system compares with a literal. This table maps
 *          an id back to its text for the JS side.
 *
 *          Ids live only in pool slots and in compiled code, and compiled code
 *          holds nothing but its own literals, which are pinned. So an entry no
 *          slot holds can be dropped, and is, once the table has doubled since
 *          the last sweep. Two strings with one id are a collision: the second
 *          is kept out of the id column (see ScriptPool), and a module whose
 *          literal collides is refused rather than run.
 */
import { stringId } from '../math/hash';

/** Every id a pool holds right now. */
export type StringIdSource = () => Iterable<number>;

const MIN_SWEEP = 1024;

export class ScriptStrings {
    private readonly text_ = new Map<number, string>();
    private readonly pinned_ = new Set<number>();
    private readonly sources_ = new Set<StringIdSource>();
    private sweepAt_ = MIN_SWEEP;

    /** The id `text` is stored as, or 0 when another string already has it. */
    intern(text: string): number {
        const id = stringId(text);
        const held = this.text_.get(id);
        if (held !== undefined) return held === text ? id : 0;
        // Before adding, so the new entry cannot be swept before a slot holds it.
        if (this.text_.size >= this.sweepAt_) this.sweep();
        this.text_.set(id, text);
        return id;
    }

    /** The text an id stands for, or undefined for one this table never gave. */
    text(id: number): string | undefined {
        return this.text_.get(id);
    }

    /**
     * Register a module's literals so compiled code can store them. All or
     * nothing: returns the first literal whose id another string already holds,
     * or null when every one is now pinned.
     */
    pin(literals: readonly string[]): string | null {
        for (const text of literals) {
            const held = this.text_.get(stringId(text));
            if (held !== undefined && held !== text) return text;
        }
        for (const text of literals) {
            const id = stringId(text);
            this.text_.set(id, text);
            this.pinned_.add(id);
        }
        return null;
    }

    /** Count a pool's ids as live; the returned function stops counting them. */
    watch(source: StringIdSource): () => void {
        this.sources_.add(source);
        return () => { this.sources_.delete(source); };
    }

    /** Drop every entry no pool holds and no module pinned. */
    sweep(): void {
        const live = new Set<number>(this.pinned_);
        for (const source of this.sources_) for (const id of source()) live.add(id);
        for (const id of this.text_.keys()) if (!live.has(id)) this.text_.delete(id);
        this.sweepAt_ = Math.max(MIN_SWEEP, this.text_.size * 2);
    }

    get size(): number {
        return this.text_.size;
    }
}

/** The one table: an id has to mean the same text in every world and pool. */
export const scriptStrings = new ScriptStrings();
