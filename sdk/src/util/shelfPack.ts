// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    util/shelfPack.ts
 * @brief   Rectangle packing into a fixed page, shared by the asset cook and the
 *          runtime glyph atlas.
 */

export interface PackPos {
    x: number;
    y: number;
}

export interface Packer {
    /** Texels. */
    readonly width: number;
    readonly height: number;
    /** Reserve a `w`×`h` cell; returns its top-left, or null if the page is full. */
    pack(w: number, h: number): PackPos | null;
    /** Drop all reservations (e.g. when rebuilding a page). */
    reset(): void;
}

/** A row opened at `y`, `height` tall, filled left→right to `x`. */
interface Shelf {
    y: number;
    height: number;
    x: number;
}

/**
 * Shelf packer, first fit across every open row. Rows keep the height of the
 * cell that opened them, so height-descending input packs tightest.
 */
export class ShelfPacker implements Packer {
    readonly width: number;
    readonly height: number;
    private shelves: Shelf[] = [];
    private yCursor = 0;

    constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
    }

    pack(w: number, h: number): PackPos | null {
        if (w <= 0 || h <= 0 || w > this.width || h > this.height) return null;

        for (const shelf of this.shelves) {
            if (h <= shelf.height && shelf.x + w <= this.width) {
                const pos: PackPos = { x: shelf.x, y: shelf.y };
                shelf.x += w;
                return pos;
            }
        }
        if (this.yCursor + h > this.height) return null;
        const pos: PackPos = { x: 0, y: this.yCursor };
        this.shelves.push({ y: this.yCursor, height: h, x: w });
        this.yCursor += h;
        return pos;
    }

    get usedHeight(): number {
        return this.yCursor;
    }

    reset(): void {
        this.shelves = [];
        this.yCursor = 0;
    }
}
