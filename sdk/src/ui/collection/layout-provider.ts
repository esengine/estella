// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { Vec2 } from '../../types';

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** Layout math for a virtualized list of fixed-size items: content size, item position and visible range. */
export interface LayoutProvider {
    getContentSize(count: number): Vec2;
    getItemRect(index: number): Rect;
    /** Inclusive start, exclusive end. Returns [0, 0] when nothing is visible. */
    getVisibleRange(viewport: Rect, count: number): [start: number, end: number];
}

// -- Linear (row or column) ---------------------------------------------------

export interface LinearLayoutOptions {
    direction?: 'row' | 'column';
    spacing?: number;
    itemSize: Vec2;
}

export class LinearLayoutProvider implements LayoutProvider {
    private readonly dir_: 'row' | 'column';
    private readonly spacing_: number;
    private readonly itemSize_: Vec2;

    constructor(opts: LinearLayoutOptions) {
        this.dir_ = opts.direction ?? 'column';
        this.spacing_ = opts.spacing ?? 0;
        this.itemSize_ = opts.itemSize;
    }

    getContentSize(count: number): Vec2 {
        if (count <= 0) return { x: 0, y: 0 };
        const main = this.mainAxis_();
        const extent = count * main + (count - 1) * this.spacing_;
        return this.dir_ === 'column'
            ? { x: this.itemSize_.x, y: extent }
            : { x: extent, y: this.itemSize_.y };
    }

    getItemRect(index: number): Rect {
        const stride = this.stride_();
        const offset = index * stride;
        return this.dir_ === 'column'
            ? { x: 0, y: offset, width: this.itemSize_.x, height: this.itemSize_.y }
            : { x: offset, y: 0, width: this.itemSize_.x, height: this.itemSize_.y };
    }

    getVisibleRange(viewport: Rect, count: number): [number, number] {
        if (count <= 0) return [0, 0];
        const stride = this.stride_();
        if (stride <= 0) return [0, count];

        const vStart = this.dir_ === 'column' ? viewport.y : viewport.x;
        const vExtent = this.dir_ === 'column' ? viewport.height : viewport.width;
        const vEnd = vStart + vExtent;

        const firstRaw = Math.floor(vStart / stride);
        const lastRaw = Math.ceil(vEnd / stride) - 1;
        const start = Math.max(0, firstRaw);
        const end = Math.min(count, lastRaw + 1);
        return start < end ? [start, end] : [0, 0];
    }

    private mainAxis_(): number {
        return this.dir_ === 'column' ? this.itemSize_.y : this.itemSize_.x;
    }

    private stride_(): number {
        return this.mainAxis_() + this.spacing_;
    }
}

// -- Measured linear (variable main-axis size) --------------------------------

export interface MeasuredLinearLayoutOptions {
    direction?: 'row' | 'column';
    spacing?: number;
    /** Fixed cross-axis size (width for a column list, height for a row). */
    crossSize: number;
    /** Main-axis size (height for a column, width for a row) of item `index`. */
    mainSizeOf: (index: number) => number;
}

/**
 * A linear list of varying item sizes, measured by `mainSizeOf`, with cached prefix sums until
 * {@link invalidate}.
 */
export class MeasuredLinearLayoutProvider implements LayoutProvider {
    private readonly dir_: 'row' | 'column';
    private readonly spacing_: number;
    private readonly crossSize_: number;
    private readonly mainSizeOf_: (index: number) => number;
    /** Prefix offsets: `offsets_[i]` = main-axis start of item `i`; length count+1. */
    private offsets_: number[] = [0];
    private total_ = 0;
    private monotone_ = true;
    private builtFor_ = -1; // item count the offsets were built for; -1 forces rebuild

    constructor(opts: MeasuredLinearLayoutOptions) {
        this.dir_ = opts.direction ?? 'column';
        this.spacing_ = opts.spacing ?? 0;
        this.crossSize_ = opts.crossSize;
        this.mainSizeOf_ = opts.mainSizeOf;
    }

    /** Re-measure on the next query (an item's data/size changed, not just the count). */
    invalidate(): void {
        this.builtFor_ = -1;
    }

    private ensure_(count: number): void {
        if (this.builtFor_ === count) return;
        const offsets = new Array<number>(count + 1);
        offsets[0] = 0;
        let monotone = true;
        for (let i = 0; i < count; i++) {
            offsets[i + 1] = offsets[i] + Math.max(0, this.mainSizeOf_(i)) + this.spacing_;
            if (!Number.isFinite(offsets[i + 1]) || offsets[i + 1] < offsets[i]) monotone = false;
        }
        this.offsets_ = offsets;
        // Drop the trailing gap after the last item.
        this.total_ = count > 0 ? offsets[count] - this.spacing_ : 0;
        this.monotone_ = monotone;
        this.builtFor_ = count;
    }

    getContentSize(count: number): Vec2 {
        this.ensure_(count);
        return this.dir_ === 'column'
            ? { x: this.crossSize_, y: this.total_ }
            : { x: this.total_, y: this.crossSize_ };
    }

    getItemRect(index: number): Rect {
        // getVisibleRange / getContentSize run first each update() and prime the cache.
        const start = this.offsets_[index] ?? 0;
        const size = Math.max(0, (this.offsets_[index + 1] ?? start) - start - this.spacing_);
        return this.dir_ === 'column'
            ? { x: 0, y: start, width: this.crossSize_, height: size }
            : { x: start, y: 0, width: size, height: this.crossSize_ };
    }

    getVisibleRange(viewport: Rect, count: number): [number, number] {
        this.ensure_(count);
        if (count <= 0) return [0, 0];
        const vStart = this.dir_ === 'column' ? viewport.y : viewport.x;
        const vEnd = vStart + (this.dir_ === 'column' ? viewport.height : viewport.width);
        if (this.monotone_) {
            let lo = 0, hi = count;
            while (lo < hi) {
                const mid = Math.floor((lo + hi) / 2);
                if (this.offsets_[mid + 1] - this.spacing_ <= vStart) lo = mid + 1;
                else hi = mid;
            }
            const start = lo;
            hi = count;
            while (lo < hi) {
                const mid = Math.floor((lo + hi) / 2);
                if (this.offsets_[mid] < vEnd) lo = mid + 1;
                else hi = mid;
            }
            return start < lo ? [start, lo] : [0, 0];
        }
        // Non-monotone or non-finite offsets retain the existing ordered scan.
        let start = 0;
        while (start < count && this.offsets_[start + 1] - this.spacing_ <= vStart) start++;
        let end = start;
        while (end < count && this.offsets_[end] < vEnd) end++;
        return start < end ? [start, end] : [0, 0];
    }
}

// -- Grid ---------------------------------------------------------------------

export interface GridLayoutOptions {
    columns: number;
    itemSize: Vec2;
    spacing?: Vec2;
}

export class GridLayoutProvider implements LayoutProvider {
    private readonly cols_: number;
    private readonly itemSize_: Vec2;
    private readonly spacing_: Vec2;

    constructor(opts: GridLayoutOptions) {
        this.cols_ = Math.max(1, opts.columns);
        this.itemSize_ = opts.itemSize;
        this.spacing_ = opts.spacing ?? { x: 0, y: 0 };
    }

    getContentSize(count: number): Vec2 {
        if (count <= 0) return { x: 0, y: 0 };
        const rows = Math.ceil(count / this.cols_);
        const width = this.cols_ * this.itemSize_.x + (this.cols_ - 1) * this.spacing_.x;
        const height = rows * this.itemSize_.y + (rows - 1) * this.spacing_.y;
        return { x: width, y: height };
    }

    getItemRect(index: number): Rect {
        const col = index % this.cols_;
        const row = Math.floor(index / this.cols_);
        return {
            x: col * (this.itemSize_.x + this.spacing_.x),
            y: row * (this.itemSize_.y + this.spacing_.y),
            width: this.itemSize_.x,
            height: this.itemSize_.y,
        };
    }

    getVisibleRange(viewport: Rect, count: number): [number, number] {
        if (count <= 0) return [0, 0];
        const rowStride = this.itemSize_.y + this.spacing_.y;
        if (rowStride <= 0) return [0, count];

        const firstRow = Math.max(0, Math.floor(viewport.y / rowStride));
        const lastRow = Math.ceil((viewport.y + viewport.height) / rowStride) - 1;
        const start = firstRow * this.cols_;
        const end = Math.min(count, (lastRow + 1) * this.cols_);
        return start < end ? [start, end] : [0, 0];
    }
}
