// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { PAGE_SIDE, pageSampleStep, type PageTable } from './pages';
import { nodeKey, PATCH_SIDES, terrainCornerKey, terrainMorphEdges, type TerrainNode } from './quadtree';

// Four edges, four corners, and two pairs of 16-bit clip coordinates.
export const TERRAIN_JOIN_RECORDS = 10;
export const TERRAIN_JOIN_CLIP_LOW = 8;
export const TERRAIN_JOIN_CLIP_HIGH = 9;
export const PAGE_JOIN_LEVEL_MASK = 3;
export const PAGE_JOIN_SHADE_ONLY = 16;
export const OVERVIEW_CONTINUE_START = 32;
export const OVERVIEW_CONTINUE_END = 64;
export const OVERVIEW_JOIN = 128;

function continuesOverview(node: TerrainNode, owner: TerrainNode, side: number, step: -1 | 1,
                           drawn: ReadonlyMap<string, TerrainNode>): boolean {
    const x = side < 2 ? 0 : step, z = side < 2 ? step : 0;
    if (!drawn.has(nodeKey(node.level, node.ix + x, node.iz + z))) return false;
    const stride = 2 ** (owner.level - node.level);
    const inside = side < 2
        ? Math.floor((node.iz + z) / stride) === owner.iz
        : Math.floor((node.ix + x) / stride) === owner.ix;
    return inside || drawn.has(nodeKey(owner.level, owner.ix + x, owner.iz + z));
}
type Upload = (y: number, height: number, bytes: Uint8Array) => void;

/** Update the smallest row span that contains all changed atlas records. */
export function uploadPageJoinRows(firstRow: number, width: number, next: Uint8Array,
                                   previous: Uint8Array | undefined, upload: Upload): void {
    const rowBytes = width * 4;
    if (!previous) {
        upload(firstRow, next.length / rowBytes, next);
        return;
    }
    const before = new Uint32Array(previous.buffer, previous.byteOffset, previous.byteLength / 4);
    const after = new Uint32Array(next.buffer, next.byteOffset, next.byteLength / 4);
    let first = 0, last = after.length - 1;
    while (first <= last && before[first] === after[first]) first++;
    if (first > last) return;
    while (before[last] === after[last]) last--;
    const start = Math.floor(first / width), end = Math.floor(last / width) + 1;
    upload(firstRow + start, end - start, next.subarray(start * rowBytes, end * rowBytes));
}

/** Join records go below the pages and above the last row reserved for height ranges. */
export function pageJoinRows(table: PageTable, records = TERRAIN_JOIN_RECORDS): number {
    const rows = Math.ceil(table.capacity * records / table.atlasSize);
    return table.perRow * PAGE_SIDE + rows < table.atlasSize ? rows : 0;
}

/** Atlas records for sampling the owning page at a shared vertex of a streamed terrain. */
export class PageJoins {
    readonly firstRow: number;
    private readonly width: number;
    private readonly rows: number;
    private previous?: Uint8Array;
    private next: Uint8Array;
    private drawn?: ReadonlyMap<string, TerrainNode>;
    private publishedEdges?: ReadonlyMap<string, number>;
    private revision = -1;
    private overviewSpacing = 0;
    private clip: readonly [number, number, number, number] | null = null;
    private publishedBounds = new Map<string, readonly [number, number]>();
    private nextBounds = new Map<string, readonly [number, number]>();

    get bounds(): ReadonlyMap<string, readonly [number, number]> { return this.publishedBounds; }

    constructor(private readonly table: PageTable, private readonly shadeOnly = false) {
        this.firstRow = table.perRow * PAGE_SIDE;
        this.width = table.atlasSize;
        this.rows = pageJoinRows(table);
        this.next = new Uint8Array(this.width * this.rows * 4);
    }

    /** Mesh placement needs the same neighbour codes that went into the atlas. */
    edgesFor(drawn: ReadonlyMap<string, TerrainNode>): ReadonlyMap<string, number> | undefined {
        return this.drawn === drawn && this.revision === this.table.revision ? this.publishedEdges : undefined;
    }

    clear(): void {
        this.drawn = undefined;
        this.publishedEdges = undefined;
        this.previous = undefined;
        this.publishedBounds.clear();
        this.nextBounds.clear();
    }

    sync(drawn: ReadonlyMap<string, TerrainNode>, overviewSpacing: number, upload: Upload,
         clip: readonly [number, number, number, number] | null = null): void {
        const table = this.table;
        const revision = table.revision;
        if (this.drawn === drawn && this.revision === revision && this.overviewSpacing === overviewSpacing && this.clip === clip) return;
        this.next.fill(0);
        const bounds = this.nextBounds;
        bounds.clear();
        const edges = new Map<string, number>();
        const corners = new Map<string, TerrainNode>();
        const record = (node: TerrainNode, x: number, z: number): void => {
            const key = terrainCornerKey(node, x, z);
            const had = corners.get(key);
            if (!had || node.level > had.level) corners.set(key, node);
        };
        for (const [key, node] of drawn) {
            const sides = terrainMorphEdges(node, drawn);
            edges.set(key, sides);
            if (this.shadeOnly) continue;
            for (let c = 0; c < 4; c++) record(node, c & 1, c >> 1);
            // The midpoint of a coarse edge can be a corner on the finer side.
            for (const [side, [dx, dz]] of PATCH_SIDES.entries()) {
                if (((sides >> (side * 2)) & 3) === 1) record(node, (1 + dx) / 2, (1 + dz) / 2);
            }
        }
        for (const [key, node] of drawn) {
            const page = table.get(key)!;
            if (clip) this.writeClip(page.slot, node, clip);
            let min = page.min, max = page.max;
            const write = (i: number, owner: TerrainNode | undefined): void => {
                if (!owner || owner.level <= node.level || owner.level > node.level + 2) return;
                const other = table.get(nodeKey(owner.level, owner.ix, owner.iz))!;
                const delta = owner.level - node.level, stride = 2 ** delta;
                const x = node.ix - owner.ix * stride, z = node.iz - owner.iz * stride;
                const offset = (page.slot * TERRAIN_JOIN_RECORDS + i) * 4;
                this.next[offset] = other.slot & 255;
                this.next[offset + 1] = other.slot >> 8;
                const overview = i < 4 && (this.shadeOnly
                    || (pageSampleStep(node.size) < overviewSpacing && pageSampleStep(owner.size) >= overviewSpacing));
                let flags = delta | (this.shadeOnly ? PAGE_JOIN_SHADE_ONLY : 0);
                if (overview) {
                    flags |= OVERVIEW_JOIN;
                    if (continuesOverview(node, owner, i, -1, drawn)) flags |= OVERVIEW_CONTINUE_START;
                    if (continuesOverview(node, owner, i, 1, drawn)) flags |= OVERVIEW_CONTINUE_END;
                }
                this.next[offset + 2] = flags;
                this.next[offset + 3] = (x + 4) | ((z + 4) << 4);
                if (!this.shadeOnly) {
                    min = Math.min(min, other.min);
                    max = Math.max(max, other.max);
                }
            };
            const sides = edges.get(key)!;
            for (const [side, [dx, dz]] of PATCH_SIDES.entries()) {
                if (((sides >> (side * 2)) & 3) !== 2) continue;
                write(side, drawn.get(nodeKey(node.level + 1, Math.floor((node.ix + dx) / 2), Math.floor((node.iz + dz) / 2))));
            }
            if (!this.shadeOnly) {
                for (let c = 0; c < 4; c++) write(4 + c, corners.get(terrainCornerKey(node, c & 1, c >> 1)));
            }
            if (min !== page.min || max !== page.max) bounds.set(key, [min, max]);
        }
        const old = this.previous;
        uploadPageJoinRows(this.firstRow, this.width, this.next, old, upload);
        // Publish the edges and culling bounds only after the atlas upload succeeds.
        this.publishedEdges = edges;
        this.nextBounds = this.publishedBounds;
        this.publishedBounds = bounds;
        this.previous = this.next;
        this.next = old ?? new Uint8Array(this.next.length);
        this.drawn = drawn;
        this.revision = revision;
        this.overviewSpacing = overviewSpacing;
        this.clip = clip;
    }

    private writeClip(slot: number, node: TerrainNode, clip: readonly [number, number, number, number]): void {
        const { x0, z0, size } = node;
        if (x0 >= clip[0] && z0 >= clip[1] && x0 + size <= clip[2] && z0 + size <= clip[3]) return;
        const at = (slot * TERRAIN_JOIN_RECORDS + TERRAIN_JOIN_CLIP_LOW) * 4;
        const limits = [clip[0] - x0, clip[1] - z0, clip[2] - x0, clip[3] - z0];
        for (const [i, value] of limits.entries()) {
            const normalized = Math.round(Math.min(Math.max(value / size, 0), 1) * 65535);
            this.next[at + i * 2] = normalized & 255;
            this.next[at + i * 2 + 1] = normalized >> 8;
        }
    }
}
