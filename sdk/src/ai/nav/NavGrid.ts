// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavGrid.ts
 * @brief   Uniform navigation grid — a walkability bitmap plus the affine map
 *          between grid cells and world space.
 *
 * For a world whose ground is one plane: free to build from cells, and a cell can be flipped while the game runs.
 * Sloped or stacked ground is {@link NavMesh}'s job. Pure, with no engine or wasm dependency.
 */

import type { Vec3 } from '../../types';
import type { NavPoint, NavQueryOptions, NavSurface, NavSurfaceSink, NavPathResult } from './NavSurface';
import { findPath, pathToWorld, shortenPath, resolveEndpoint } from './pathfind';

/** Its own type rather than a world vector, so a cell cannot be passed where world units are expected. */
export interface Cell {
    x: number;
    y: number;
}

/** How many walkability changes a grid remembers by cell. */
const CHANGE_LOG = 256;

export interface NavGridOptions {
    width: number;
    height: number;
    /** World units per cell side. */
    cellSize: number;
    origin?: { x: number; y: number; z?: number };
    plane?: 'xy' | 'xz';
    /** Row-major, 1 = walkable. Defaults to fully walkable; copied, not retained. */
    walkable?: ArrayLike<number>;
}

/**
 * A square grid with a walkability mask and optional per-cell costs. `gy` increases with world +Y; a Y-down source
 * (a tilemap) flips rows when it builds the grid.
 */
export class NavGrid implements NavSurface {
    readonly plane: 'xy' | 'xz';
    readonly up: Vec3;
    readonly width: number;
    readonly height: number;
    readonly cellSize: number;
    /** Cell (0,0)'s centre. */
    readonly originX: number;
    readonly originY: number;
    readonly originZ: number;
    /** Row-major, 1 = walkable. Change it through {@link setWalkable}. */
    readonly walkable: Uint8Array;
    /** Null while nothing blocks. Kept apart from `walkable` so a door closing and reopening cannot erase the map. */
    private obstructed_: Uint8Array | null = null;
    /** Null while every cell costs the same. */
    private cost_: Float32Array | null = null;
    private topologyRevision_ = 0;
    /** Ring buffer of changed cells, so a reader repairs those cells instead of comparing the whole grid. */
    private readonly changeLog_ = new Int32Array(CHANGE_LOG);
    private changeCount_ = 0;
    /** The change count at the last change that named no cell (every obstruction lifted at once). */
    private changeFlood_ = 0;

    /** @internal Invalidates derived connectivity after walkability changes. */
    get topologyRevision(): number { return this.topologyRevision_; }

    /** @internal The mark a reader keeps for {@link changesSince}. */
    get changeCount(): number { return this.changeCount_; }

    /**
     * @internal Appends the row-major indices changed since `mark` (a cell may repeat). False when the log no longer
     * holds them all or a change named no cell; the reader then compares the grid itself.
     */
    changesSince(mark: number, out: number[]): boolean {
        if (mark < this.changeFlood_ || this.changeCount_ - mark > CHANGE_LOG) return false;
        for (let k = mark; k < this.changeCount_; k++) out.push(this.changeLog_[k % CHANGE_LOG]!);
        return true;
    }

    private logChange_(index: number): void {
        this.changeLog_[this.changeCount_ % CHANGE_LOG] = index;
        this.changeCount_++;
    }

    constructor(opts: NavGridOptions) {
        this.width = opts.width;
        this.height = opts.height;
        this.cellSize = opts.cellSize;
        this.originX = opts.origin?.x ?? 0;
        this.originY = opts.origin?.y ?? 0;
        this.originZ = opts.origin?.z ?? 0;
        this.plane = opts.plane ?? 'xy';
        this.up = this.plane === 'xz' ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };

        const n = this.width * this.height;
        this.walkable = new Uint8Array(n);
        if (opts.walkable) {
            this.walkable.set(opts.walkable as ArrayLike<number>, 0);
        } else {
            this.walkable.fill(1);
        }
    }

    index(gx: number, gy: number): number {
        return gy * this.width + gx;
    }

    inBounds(gx: number, gy: number): boolean {
        return gx >= 0 && gy >= 0 && gx < this.width && gy < this.height;
    }

    isWalkable(gx: number, gy: number): boolean {
        if (!this.inBounds(gx, gy)) return false;
        const i = gy * this.width + gx;
        return this.walkable[i] === 1 && (this.obstructed_ === null || this.obstructed_[i] === 0);
    }

    setWalkable(gx: number, gy: number, walkable: boolean): void {
        if (!this.inBounds(gx, gy)) return;
        if (this.walkable[gy * this.width + gx] === (walkable ? 1 : 0)) return;
        this.walkable[gy * this.width + gx] = walkable ? 1 : 0;
        this.logChange_(gy * this.width + gx);
        this.topologyRevision_++;
        this.clearance_ = null;
    }

    /** Leaves the map's own walkability untouched, so lifting an obstacle gives back exactly the ground that was there. */
    setObstructed(gx: number, gy: number, obstructed: boolean): void {
        if (!this.inBounds(gx, gy)) return;
        if (!this.obstructed_) {
            if (!obstructed) return;
            this.obstructed_ = new Uint8Array(this.width * this.height);
        }
        if (this.obstructed_[gy * this.width + gx] === (obstructed ? 1 : 0)) return;
        this.obstructed_[gy * this.width + gx] = obstructed ? 1 : 0;
        this.logChange_(gy * this.width + gx);
        this.topologyRevision_++;
        this.clearance_ = null;
    }

    clearObstructions(): void {
        if (!this.obstructed_) return;
        this.obstructed_.fill(0);
        this.changeFlood_ = ++this.changeCount_;
        this.topologyRevision_++;
        this.clearance_ = null;
    }

    /** Against 1 for open ground. A cost never blocks: with no other way, an agent pays it. */
    costAt(gx: number, gy: number): number {
        if (!this.cost_ || !this.inBounds(gx, gy)) return 1;
        return this.cost_[gy * this.width + gx]!;
    }

    setCost(gx: number, gy: number, cost: number): void {
        if (!this.inBounds(gx, gy)) return;
        if (!this.cost_) {
            if (cost === 1) return;
            this.cost_ = new Float32Array(this.width * this.height).fill(1);
        }
        this.cost_[gy * this.width + gx] = cost > 0 ? cost : 1;
    }

    clearCosts(): void {
        this.cost_?.fill(1);
    }

    /** Cells to the nearest blocker, off-grid counting as blocked. Computed on first ask, dropped on any change. */
    clearanceAt(gx: number, gy: number): number {
        if (!this.inBounds(gx, gy)) return 0;
        if (!this.clearance_) {
            const mask = this.obstructed_
                ? this.walkable.map((v, i) => this.obstructed_![i] ? 0 : v)
                : this.walkable;
            this.clearance_ = buildClearance(this.width, this.height, mask);
        }
        return this.clearance_[gy * this.width + gx];
    }

    private clearance_: Uint8Array | null = null;

    get originV(): number { return this.plane === 'xz' ? this.originZ : this.originY; }

    planeV(p: NavPoint): number { return this.plane === 'xz' ? p.z ?? 0 : p.y; }

    cellToWorld(gx: number, gy: number): Vec3 {
        return this.plane === 'xz'
            ? { x: this.originX + gx * this.cellSize, y: this.originY, z: this.originZ + gy * this.cellSize }
            : { x: this.originX + gx * this.cellSize, y: this.originY + gy * this.cellSize, z: this.originZ };
    }

    worldToCell(p: NavPoint): Cell {
        return {
            x: Math.round((p.x - this.originX) / this.cellSize),
            y: Math.round((this.planeV(p) - this.originV) / this.cellSize),
        };
    }

    /** Outward ring search; null when nothing fits within `maxRadius`. */
    nearestWalkable(gx: number, gy: number, maxRadius = 8, clearance = 0): Cell | null {
        const fits = (cx: number, cy: number): boolean =>
            this.isWalkable(cx, cy) && (clearance <= 0 || this.clearanceAt(cx, cy) >= clearance);
        if (fits(gx, gy)) return { x: gx, y: gy };
        for (let r = 1; r <= maxRadius; r++) {
            for (let dy = -r; dy <= r; dy++) {
                for (let dx = -r; dx <= r; dx++) {
                    if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
                    if (fits(gx + dx, gy + dy)) return { x: gx + dx, y: gy + dy };
                }
            }
        }
        return null;
    }

    findWorldPath(from: NavPoint, to: NavPoint, opts?: NavQueryOptions): Vec3[] | null {
        const radius = opts?.radius ?? 0;
        const clearance = radius > 0 ? Math.ceil(radius / this.cellSize + 0.5) : 0;
        const cells = findPath(this, this.worldToCell(from), this.worldToCell(to), { clearance });
        return cells ? pathToWorld(this, shortenPath(this, cells, clearance)) : null;
    }

    isNavigable(p: NavPoint, opts?: NavQueryOptions): boolean {
        const cell = this.worldToCell(p);
        if (!this.isWalkable(cell.x, cell.y)) return false;
        const radius = Math.max(0, opts?.radius ?? 0);
        if (radius === 0) return true;
        if (!Number.isFinite(radius)) return false;
        const half = this.cellSize / 2;
        const v = this.planeV(p);
        const originV = this.originV;
        if (p.x - radius < this.originX - half || v - radius < originV - half
            || p.x + radius > this.originX + (this.width - 1) * this.cellSize + half
            || v + radius > originV + (this.height - 1) * this.cellSize + half) return false;
        const x0 = Math.max(0, Math.ceil((p.x - radius - half - this.originX) / this.cellSize));
        const x1 = Math.min(this.width - 1, Math.floor((p.x + radius + half - this.originX) / this.cellSize));
        const y0 = Math.max(0, Math.ceil((v - radius - half - originV) / this.cellSize));
        const y1 = Math.min(this.height - 1, Math.floor((v + radius + half - originV) / this.cellSize));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            if (this.isWalkable(x, y)) continue;
            const dx = Math.max(0, Math.abs(p.x - (this.originX + x * this.cellSize)) - half);
            const dy = Math.max(0, Math.abs(v - (originV + y * this.cellSize)) - half);
            if (dx * dx + dy * dy < radius * radius - 1e-8) return false;
        }
        return true;
    }

    /** Does not treat a best-effort partial path as arrival. */
    queryWorldPath(from: NavPoint, to: NavPoint, opts?: NavQueryOptions): NavPathResult {
        const radius = opts?.radius ?? 0;
        const clearance = radius > 0 ? Math.ceil(radius / this.cellSize + 0.5) : 0;
        const start = resolveEndpoint(this, this.worldToCell(from), 8, clearance);
        if (!start) return { path: null, status: 'unavailable', reason: 'start-unavailable' };
        const target = resolveEndpoint(this, this.worldToCell(to), 8, clearance);
        if (!target) return { path: null, status: 'unavailable', reason: 'target-unavailable' };
        const path = this.findWorldPath(from, to, opts);
        const reaches = (p: Vec3[] | null, cell: Cell | null) => {
            if (!p?.length || !cell) return false;
            const end = this.worldToCell(p[p.length - 1]!);
            return end.x === cell.x && end.y === cell.y;
        };
        if (reaches(path, target)) return { path, status: 'complete', reason: 'none' };
        if (clearance > 0 && reaches(this.findWorldPath(from, to), resolveEndpoint(this, this.worldToCell(to), 8, 0))) {
            return { path, status: path ? 'partial' : 'unavailable', reason: 'insufficient-clearance' };
        }
        return { path, status: path ? 'partial' : 'unavailable', reason: 'disconnected' };
    }

    /** The corner array is reused between calls; see {@link NavSurfaceSink}. */
    describe(sink: NavSurfaceSink): void {
        const h = this.cellSize / 2;
        const xz = this.plane === 'xz';
        const corner = (): Vec3 => this.cellToWorld(0, 0);
        const put = (out: Vec3, u: number, v: number): void => {
            out.x = u;
            if (xz) out.z = v; else out.y = v;
        };
        const quad: Vec3[] = [corner(), corner(), corner(), corner()];
        const a: Vec3 = corner();
        const b: Vec3 = corner();
        const originV = this.originV;

        for (let gy = 0; gy < this.height; gy++) {
            for (let gx = 0; gx < this.width; gx++) {
                if (!this.isWalkable(gx, gy)) continue;
                const cx = this.originX + gx * this.cellSize;
                const cy = originV + gy * this.cellSize;
                put(quad[0]!, cx - h, cy - h);
                put(quad[1]!, cx + h, cy - h);
                put(quad[2]!, cx + h, cy + h);
                put(quad[3]!, cx - h, cy + h);
                sink.face(quad);

                for (let e = 0; e < 4; e++) {
                    const dx = e === 0 ? 1 : e === 2 ? -1 : 0;
                    const dy = e === 1 ? 1 : e === 3 ? -1 : 0;
                    if (this.isWalkable(gx + dx, gy + dy)) continue;
                    const p = quad[e]!;
                    const q = quad[(e + 1) % 4]!;
                    a.x = p.x; a.y = p.y; a.z = p.z;
                    b.x = q.x; b.y = q.y; b.z = q.z;
                    sink.border(a, b);
                }
            }
        }
    }
}

/** Keep the built-in predicate identifiable if a project overrides the prototype. */
export const gridStandingQuery = NavGrid.prototype.isNavigable;

/**
 * Two-sweep 3-4 chamfer transform, close to the euclidean distance to the nearest blocked cell. Reported in whole
 * cells (3 is the orthogonal weight), capped at 255.
 */
function buildClearance(width: number, height: number, walkable: Uint8Array): Uint8Array {
    const FAR = 0x7fff;
    const d = new Int32Array(width * height);
    const at = (x: number, y: number): number =>
        (x < 0 || y < 0 || x >= width || y >= height ? 0 : d[y * width + x]);

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (walkable[i] !== 1) { d[i] = 0; continue; }
            d[i] = Math.min(FAR, at(x - 1, y) + 3, at(x, y - 1) + 3,
                at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
        }
    }
    for (let y = height - 1; y >= 0; y--) {
        for (let x = width - 1; x >= 0; x--) {
            const i = y * width + x;
            if (walkable[i] !== 1) continue;
            d[i] = Math.min(d[i], at(x + 1, y) + 3, at(x, y + 1) + 3,
                at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
        }
    }

    const out = new Uint8Array(width * height);
    for (let i = 0; i < out.length; i++) out[i] = Math.min(255, Math.round(d[i] / 3));
    return out;
}
