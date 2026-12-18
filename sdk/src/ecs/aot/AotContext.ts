// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotContext.ts
 * @brief   The web host half of the AOT ABI: pack rows, resolve resources, fill a SysCtx in engine memory.
 * @details In TypeScript because queries and pool slot maps live here. The arena is reused per call.
 */

import type { PoolBlock, PoolMemory } from '../ScriptPool';
import { CMD_WORDS, EVENT_OUT_WORDS, QUERYROWS_WORDS, SYSCTX_WORDS } from './abiDigest';

// The struct sizes and the command kinds have one author, and it is not this
// file: `abiDigest.ts`, which the compiler reads too. Re-exported so call sites
// name the ABI rather than the digest.
export {
    SYSCTX_WORDS, QUERYROWS_WORDS, CMD_WORDS, EVENT_OUT_WORDS, CMD_DESPAWN, CMD_REMOVE,
} from './abiDigest';

/** One record the compiled code appended. */
export interface AotCommand {
    readonly kind: number;
    readonly a: number;
}

/** The `n` records in `words` from word `at`, CMD_WORDS each: as the web road reads its ctx, and the native road
 *  the copy its host hands back. */
export function readCommands(words: Uint32Array, at: number, n: number): AotCommand[] {
    const out: AotCommand[] = [];
    for (let i = 0; i < n; i++) out.push({ kind: words[at + i * CMD_WORDS]!, a: words[at + i * CMD_WORDS + 1]! });
    return out;
}

/** One event record a call appended: its writer slot, then its fields. */
export interface AotEventRecord {
    readonly slot: number;
    readonly fields: readonly number[];
}

/**
 * The `used` doubles of records in `f64`, each its slot then `lengthOf(slot) - 1` fields: as the web road reads
 * its ctx, and the native road the copy its host hands back. Records are variable length, so the reader is told how
 * long each one is: the caller knows, from what the system declared.
 */
export function readEvents(f64: Float64Array, used: number, lengthOf: (slot: number) => number): AotEventRecord[] {
    const out: AotEventRecord[] = [];
    for (let i = 0; i < used;) {
        const slot = f64[i]!;
        const len = lengthOf(slot);
        out.push({ slot, fields: [...f64.subarray(i + 1, i + len)] });
        i += len;
    }
    return out;
}

/**
 * The per-call scratch, in engine memory. One instance per system is enough —
 * a call is over before the next begins, and nothing may outlive it.
 */
export class AotContext {
    private block: PoolBlock | null = null;
    private disposed = false;
    private words: Uint32Array = EMPTY;
    private cmdCap: number;
    /** f64 slots a call may append across every writer it declared. */
    private eventCap: number;

    constructor(private readonly memory: PoolMemory, cmdCap = 256, eventCap = 512) {
        this.cmdCap = cmdCap;
        this.eventCap = eventCap;
    }

    /** Hand the block back; the arena is dead after this. */
    dispose(): void {
        this.disposed = true;
        const block = this.block;
        this.block = null;
        this.words = EMPTY;
        if (block) this.memory.release(block);
    }

    /** Lay out one call and return the ctx address. Rows arrive packed in query order; `resources[j]` is the j-th Res. */
    build(
        rows: Uint32Array,
        rowWords: number,
        offsets: Uint32Array,
        counts: Uint32Array,
        resources: readonly number[],
    ): number {
        if (this.disposed) throw new Error('AotContext is disposed');
        const queryCount = counts.length;
        const need = SYSCTX_WORDS
            + queryCount * QUERYROWS_WORDS
            + rowWords
            + resources.length
            + 1                              // the count, which the code writes back
            + this.cmdCap * CMD_WORDS
            + EVENT_OUT_WORDS + 1 + this.eventCap * 2;   // f64 slots are two words
        this.reserve_(need);

        const base = this.block!.byteOffset;
        const w = this.words;
        // Laid out in one pass, each table after the last, so the addresses are
        // known before anything that points at them is written.
        const queryTable = SYSCTX_WORDS;
        const rowsAt = queryTable + queryCount * QUERYROWS_WORDS;
        w.set(rows.subarray(0, rowWords), rowsAt);
        let at = rowsAt + rowWords;
        const resTable = at;
        for (const r of resources) w[at++] = r;
        const countAt = at++;
        w[countAt] = 0;
        const cmdBuf = at;

        for (let k = 0; k < queryCount; k++) {
            const slot = queryTable + k * QUERYROWS_WORDS;
            w[slot] = base + (rowsAt + offsets[k]!) * 4;
            w[slot + 1] = counts[k]!;
        }
        // The event queue: a header of three addresses, its own used-count, and
        // the f64 records themselves. A system that writes none still gets a
        // valid header, because the code reads it before it knows.
        let evAt = cmdBuf + this.cmdCap * CMD_WORDS;
        const evHeader = evAt;
        evAt += EVENT_OUT_WORDS;
        const evCountAt = evAt++;
        w[evCountAt] = 0;
        const evBuf = (evAt + 1) & ~1;       // an f64 record starts 8-aligned
        w[evHeader] = base + evBuf * 4;
        // In doubles, as EsEventOut.cap is: the code writes up to it, so it is the room reserved above and no more.
        w[evHeader + 1] = this.eventCap;
        w[evHeader + 2] = base + evCountAt * 4;

        w[0] = base + queryTable * 4;
        w[1] = base + resTable * 4;
        w[2] = base + cmdBuf * 4;
        w[3] = this.cmdCap;
        w[4] = base + countAt * 4;
        w[5] = base + evHeader * 4;
        // No parallel-for: wasm runs a system's row loops on this one thread.
        w[6] = 0;
        this.countAt_ = countAt;
        this.cmdAt_ = cmdBuf;
        this.evCountAt_ = evCountAt;
        this.evBufAt_ = evBuf;
        this.address_ = base;
        return base;
    }

    /** What the call appended. Valid until the next `build`. */
    commands(): AotCommand[] {
        if (this.block === null) return [];
        const w = this.view_();
        return readCommands(w, this.cmdAt_, w[this.countAt_]!);
    }

    /**
     * What the call SENT: each record is a writer slot then its fields, in the
     * order the manifest declares. Valid until the next `build`.
     */
    events(): AotEventRecord[] {
        if (this.block === null) return [];
        const w = this.view_();
        const f64 = new Float64Array(w.buffer, w.byteOffset + this.evBufAt_ * 4,
            Math.max(0, Math.floor((w.byteLength - this.evBufAt_ * 4) / 8)));
        return readEvents(f64, w[this.evCountAt_]!, (slot) => this.lengthOf_(slot));
    }

    /** How long one writer's record is, set by the caller before the call. */
    setRecordLengths(lengths: readonly number[]): void {
        this.lengths_ = lengths;
    }

    private lengthOf_(slot: number): number {
        return (this.lengths_[slot] ?? 0) + 1;
    }

    private lengths_: readonly number[] = [];
    private countAt_ = 0;
    private cmdAt_ = 0;
    private evCountAt_ = 0;
    private evBufAt_ = 0;
    private address_ = 0;

    /** The ctx `build` last laid out. */
    get address(): number {
        return this.address_;
    }

    private reserve_(words: number): void {
        if (this.block !== null && words * 4 <= this.block.byteLength) {
            this.words = this.view_();
            return;
        }
        const want = Math.max(words * 4 * 2, 1024);
        const block = this.memory.alloc(want);
        // After the allocation, never before: growing the heap detaches every
        // view of it, including the one this is about to replace.
        const old = this.block;
        this.block = block;
        this.words = this.view_();
        if (old) this.memory.release(old);
    }

    /** The words of this arena, over whatever buffer the heap is in now. */
    private view_(): Uint32Array {
        const block = this.block!;
        const buffer = this.memory.current?.(block) ?? block.buffer;
        return new Uint32Array(buffer, block.byteOffset, block.byteLength >> 2);
    }
}

const EMPTY = new Uint32Array(0);
