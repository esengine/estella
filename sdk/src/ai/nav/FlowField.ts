// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  FlowField.ts — one answer for a crowd: from every cell of a NavGrid, the way to the nearest goal.
 *
 * A path is planned per agent, and a thousand agents making for one place plan a thousand of them. A flow field is
 * planned once: each cell holds what it costs to reach a goal from there and which neighbour to step to, and every
 * agent reads the cell it stands in. It suits many walkers with few destinations (a horde on a base, a crowd to the
 * exits); agents with destinations of their own want paths.
 *
 *  - The field is made outward from the goals, and `update(maxMs)` does a slice of that work: a large grid is built
 *    over several frames, nearest the goals first, and the cells already reached can be read meanwhile.
 *  - A cell that changes is repaired where it stands (`cellChanged`, or by itself when the grid's walkability
 *    changes): a wall that falls re-plans the cells that gain by it and no others.
 *  - `breach` prices walking THROUGH a blocked cell instead of forbidding it, so the cheapest way may lead into a
 *    wall: `next` then names a blocked cell, and what the walker does about it (chew, wait) is the game's.
 */
import type { Cell, NavGrid } from './NavGrid';
import type { NavPoint } from './NavSurface';

/** Step from a cell to its neighbour `d`: 0-3 straight (+x, -x, +y, -y), 4-7 diagonal. */
export const FLOW_DX: readonly number[] = [1, -1, 0, 0, 1, 1, -1, -1];
export const FLOW_DY: readonly number[] = [0, 0, 1, -1, 1, -1, 1, -1];

const NONE = -1;
/** Past this many changed cells in one sync, building again is cheaper than repairing each. */
const RESYNC_REBUILD = 512;

export interface FlowFieldOptions {
    /**
     * What walking through a blocked cell costs on top of the step, in cells of open ground: a number for every blocked
     * cell, or a function of the cell. `Infinity` (the default) keeps blocked cells closed. A walker never passes a
     * blocked cell diagonally.
     */
    breach?: number | ((gx: number, gy: number) => number);
    /** Whether a step may be diagonal, between two open cells past two open corners. Default true. */
    diagonals?: boolean;
}

export class FlowField {
    /** Cost to the nearest goal from each cell, row-major, in cells of open ground; `Infinity` where none is reached. */
    readonly distance: Float32Array;
    /** The neighbour to step to from each cell, as an index into {@link FLOW_DX} / {@link FLOW_DY}; -1 at a goal and where none is reached. */
    readonly toward: Int8Array;

    private readonly w_: number;
    private readonly h_: number;
    private readonly breach_: (gx: number, gy: number) => number;
    private readonly diagonals_: boolean;
    /** What stepping into each cell costs as the field last read it, and whether it was blocked. */
    private readonly enter_: Float32Array;
    private readonly blocked_: Uint8Array;
    private readonly goal_: Uint8Array;
    private goals_: number[] = [];
    private topology_ = -1;
    private changeMark_ = 0;
    private revision_ = 0;

    private heapKey_ = new Float64Array(1024);
    private heapCell_ = new Int32Array(1024);
    private heapSize_ = 0;
    private mark_: Uint8Array | null = null;

    constructor(readonly grid: NavGrid, options: FlowFieldOptions = {}) {
        const n = grid.width * grid.height;
        this.w_ = grid.width; this.h_ = grid.height;
        this.distance = new Float32Array(n).fill(Infinity);
        this.toward = new Int8Array(n).fill(NONE);
        this.enter_ = new Float32Array(n);
        this.blocked_ = new Uint8Array(n);
        this.goal_ = new Uint8Array(n);
        const breach = options.breach ?? Infinity;
        this.breach_ = typeof breach === 'function' ? breach : () => breach;
        this.diagonals_ = options.diagonals ?? true;
        this.readGrid_();
    }

    /** Rises each time the goals are set or a cell is repaired: a reader that caches a direction compares it. */
    get revision(): number { return this.revision_; }

    /** Whether every cell holds its final answer. False while a build or a repair has work left for {@link update}. */
    get settled(): boolean { return this.heapSize_ === 0 && this.topology_ === this.grid.topologyRevision; }

    /**
     * Where the crowd is making for. The field is planned again from these cells; call {@link update} to do the work.
     * A goal in a blocked cell (a building) is reached from beside it: `next` names it from an adjacent cell.
     */
    setGoals(goals: readonly Cell[]): void {
        this.goal_.fill(0);
        this.goals_ = [];
        for (const g of goals) {
            if (!this.grid.inBounds(g.x, g.y)) continue;
            const i = g.y * this.w_ + g.x;
            if (!this.goal_[i]) { this.goal_[i] = 1; this.goals_.push(i); }
        }
        this.readGrid_();
        this.restart_();
    }

    /**
     * Do up to `maxMs` of the planning left (all of it when omitted). True once the field is settled.
     *
     * A change in the grid's walkability since the last call is found here and repaired.
     */
    update(maxMs: number = Infinity): boolean {
        if (this.topology_ !== this.grid.topologyRevision) this.syncTopology_();
        if (this.heapSize_ === 0) return true;
        const timed = Number.isFinite(maxMs);
        const until = timed ? performance.now() + maxMs : 0;
        const dist = this.distance, toward = this.toward, enter = this.enter_, blocked = this.blocked_, goal = this.goal_;
        const w = this.w_, h = this.h_, diagonals = this.diagonals_ ? 8 : 4;
        let pops = 0;
        while (this.heapSize_ > 0) {
            if (timed && (++pops & 127) === 0 && performance.now() >= until) return false;
            const key = this.heapKey_[0]!, v = this.pop_();
            // An entry is live only while it is the cell's answer: a better one has replaced it, or a repair has forgotten it.
            if (key !== dist[v]!) continue;
            // What it costs a walker to step into `v`: a goal is entered at the price of open ground, whatever stands in it.
            const into = goal[v] ? 1 : enter[v]!;
            if (into === Infinity) continue;
            const vx = v % w, vy = (v / w) | 0, vBlocked = blocked[v]!;
            for (let d = 0; d < diagonals; d++) {
                // `u` is the cell a walker would come from: stepping `d` from it arrives at `v`.
                const ux = vx - FLOW_DX[d]!, uy = vy - FLOW_DY[d]!;
                if (ux < 0 || uy < 0 || ux >= w || uy >= h) continue;
                const u = uy * w + ux;
                let cost = into;
                if (d >= 4) {
                    if (vBlocked || blocked[u] || blocked[vy * w + ux] || blocked[uy * w + vx]) continue;
                    cost *= Math.SQRT2;
                }
                // Rounded to what the array holds, so the queued key and the stored distance are the same number.
                const next = Math.fround(key + cost);
                if (next < dist[u]!) { dist[u] = next; toward[u] = d; this.push_(next, u); }
            }
        }
        return true;
    }

    /**
     * Say that a cell's walkability, cost or breach price changed. Walkability is noticed without this; a cost set with
     * `NavGrid.setCost`, or a breach price that follows a wall's damage, is not.
     */
    cellChanged(gx: number, gy: number): void {
        if (!this.grid.inBounds(gx, gy)) return;
        const i = gy * this.w_ + gx;
        const wasBlocked = this.blocked_[i]!, was = this.enter_[i]!;
        this.readCell_(gx, gy);
        const blocked = this.blocked_[i]!, now = this.enter_[i]!;
        if (blocked === wasBlocked && now === was) return;
        if (this.goals_.length === 0) return;
        this.revision_++;
        // Nothing got harder: a step into the cell is no dearer and no step past it was closed. Then no cell's answer
        // can be too low, and it is enough to offer the cells around the change their new neighbours.
        if (now <= was && blocked <= wasBlocked) this.offerAround_(gx, gy);
        else this.raiseAround_(gx, gy);
    }

    /** Cost to the nearest goal from a cell, in cells of open ground; `Infinity` off the grid and where none is reached. */
    distanceAt(gx: number, gy: number): number {
        return this.grid.inBounds(gx, gy) ? this.distance[gy * this.w_ + gx]! : Infinity;
    }

    /**
     * The cell to step to from `(gx, gy)`, as a row-major index, or -1 at a goal, off the grid and where no goal is
     * reached. With a `breach` price it may be a blocked cell: ask the grid before walking in.
     */
    next(gx: number, gy: number): number {
        if (!this.grid.inBounds(gx, gy)) return NONE;
        const d = this.toward[gy * this.w_ + gx]!;
        return d < 0 ? NONE : (gy + FLOW_DY[d]!) * this.w_ + gx + FLOW_DX[d]!;
    }

    /**
     * The way to walk from a world position: a unit vector in the grid's plane toward the centre of the next cell,
     * written to `out`. False (and `out` zeroed) at a goal and where no goal is reached.
     */
    directionAt(p: NavPoint, out: { x: number; y: number }): boolean {
        const grid = this.grid, cell = grid.worldToCell(p), target = this.next(cell.x, cell.y);
        if (target < 0) { out.x = 0; out.y = 0; return false; }
        const dx = grid.originX + (target % this.w_) * grid.cellSize - p.x;
        const dy = grid.originV + ((target / this.w_) | 0) * grid.cellSize - grid.planeV(p);
        const len = Math.hypot(dx, dy);
        if (len < 1e-6) { out.x = 0; out.y = 0; return false; }
        out.x = dx / len; out.y = dy / len;
        return true;
    }

    // ---------------------------------------------------------------------------------------------------------------

    private readCell_(gx: number, gy: number): void {
        const i = gy * this.w_ + gx, grid = this.grid;
        if (grid.isWalkable(gx, gy)) { this.blocked_[i] = 0; this.enter_[i] = grid.costAt(gx, gy); return; }
        const breach = this.breach_(gx, gy);
        this.blocked_[i] = 1;
        this.enter_[i] = breach >= 0 ? 1 + breach : Infinity;
    }

    private readGrid_(): void {
        for (let y = 0; y < this.h_; y++) for (let x = 0; x < this.w_; x++) this.readCell_(x, y);
        this.topology_ = this.grid.topologyRevision;
        this.changeMark_ = this.grid.changeCount;
    }

    private restart_(): void {
        this.distance.fill(Infinity);
        this.toward.fill(NONE);
        this.heapSize_ = 0;
        for (const g of this.goals_) { this.distance[g] = 0; this.push_(0, g); }
        this.revision_++;
    }

    /** Walkability changed somewhere: find the cells and repair each, or build again when there are many. */
    private syncTopology_(): void {
        const grid = this.grid, changed: number[] = [];
        // The grid's own list of what changed, where it still holds it; the whole grid compared otherwise.
        if (!grid.changesSince(this.changeMark_, changed)) {
            changed.length = 0;
            for (let y = 0, i = 0; y < this.h_; y++) for (let x = 0; x < this.w_; x++, i++) {
                if ((grid.isWalkable(x, y) ? 0 : 1) !== this.blocked_[i]) changed.push(i);
            }
        }
        this.topology_ = grid.topologyRevision;
        this.changeMark_ = grid.changeCount;
        if (changed.length > RESYNC_REBUILD) { this.readGrid_(); if (this.goals_.length) this.restart_(); return; }
        for (const i of changed) this.cellChanged(i % this.w_, (i / this.w_) | 0);
    }

    /** The cell and its eight neighbours go back on the queue as they are: each offers its answer to those around it. */
    private offerAround_(gx: number, gy: number): void {
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const x = gx + dx, y = gy + dy;
            if (x < 0 || y < 0 || x >= this.w_ || y >= this.h_) continue;
            const i = y * this.w_ + x;
            if (this.distance[i]! < Infinity) this.push_(this.distance[i]!, i);
        }
    }

    /**
     * Something got harder at `(gx, gy)`. Every step whose price or right of way could have changed lies inside the
     * three-by-three block around it, so the cells whose answer leaned on one are forgotten, with every cell that
     * leaned on them in turn, and the cells left standing around the gap are queued to fill it again.
     */
    private raiseAround_(gx: number, gy: number): void {
        const w = this.w_, h = this.h_, dist = this.distance, toward = this.toward;
        const mark = this.mark_ ?? (this.mark_ = new Uint8Array(w * h));
        const cleared: number[] = [];
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const x = gx + dx, y = gy + dy;
            if (x < 0 || y < 0 || x >= w || y >= h) continue;
            const i = y * w + x, d = toward[i]!;
            if (d < 0 || mark[i]) continue;
            const tx = x + FLOW_DX[d]!, ty = y + FLOW_DY[d]!;
            if (Math.abs(tx - gx) <= 1 && Math.abs(ty - gy) <= 1) { mark[i] = 1; cleared.push(i); }
        }
        for (let k = 0; k < cleared.length; k++) {
            const c = cleared[k]!, cx = c % w, cy = (c / w) | 0;
            for (let d = 0; d < 8; d++) {
                // The neighbour that would step `d` to arrive at `c`.
                const x = cx - FLOW_DX[d]!, y = cy - FLOW_DY[d]!;
                if (x < 0 || y < 0 || x >= w || y >= h) continue;
                const n = y * w + x;
                if (!mark[n] && toward[n] === d) { mark[n] = 1; cleared.push(n); }
            }
        }
        for (const c of cleared) { dist[c] = Infinity; toward[c] = NONE; }
        for (const c of cleared) {
            const cx = c % w, cy = (c / w) | 0;
            for (let d = 0; d < 8; d++) {
                const x = cx + FLOW_DX[d]!, y = cy + FLOW_DY[d]!;
                if (x < 0 || y < 0 || x >= w || y >= h) continue;
                const n = y * w + x;
                if (!mark[n] && dist[n]! < Infinity) this.push_(dist[n]!, n);
            }
        }
        for (const c of cleared) mark[c] = 0;
        // The block's own survivors too: a change that is harder one way may be easier another.
        this.offerAround_(gx, gy);
    }

    private push_(key: number, cell: number): void {
        if (this.heapSize_ === this.heapKey_.length) {
            const keys = new Float64Array(this.heapSize_ * 2), cells = new Int32Array(this.heapSize_ * 2);
            keys.set(this.heapKey_); cells.set(this.heapCell_);
            this.heapKey_ = keys; this.heapCell_ = cells;
        }
        const k = this.heapKey_, c = this.heapCell_;
        let i = this.heapSize_++;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (k[p]! <= key) break;
            k[i] = k[p]!; c[i] = c[p]!; i = p;
        }
        k[i] = key; c[i] = cell;
    }

    private pop_(): number {
        const k = this.heapKey_, c = this.heapCell_, top = c[0]!;
        const n = --this.heapSize_;
        if (n > 0) {
            const key = k[n]!, cell = c[n]!;
            let i = 0;
            for (;;) {
                let child = i * 2 + 1;
                if (child >= n) break;
                if (child + 1 < n && k[child + 1]! < k[child]!) child++;
                if (k[child]! >= key) break;
                k[i] = k[child]!; c[i] = c[child]!; i = child;
            }
            k[i] = key; c[i] = cell;
        }
        return top;
    }
}
