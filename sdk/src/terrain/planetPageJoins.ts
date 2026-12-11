// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

import { pageJoinRows, uploadPageJoinRows } from './pageJoins';
import { PAGE_SIDE, type PageTable } from './pages';
import { sphereEdgeNeighbours } from './planetEdgeStitch';
import { direction, facePlace, nodeRect, sphereNodeKey, type SphereNode } from './sphere';

const RECORDS = 4;
export const PLANET_JOIN_CONTINUE_START = 64;
export const PLANET_JOIN_CONTINUE_END = 128;

/** Pack the part of the coarse edge covered by the fine patch, including cube-face reversals. */
export function planetPageJoin(levels: number, fine: SphereNode, edge: number, coarse: SphereNode,
                               slot: number): readonly [number, number, number, number] {
    const { u0, v0, span } = nodeRect(levels, fine);
    const fixed = edge % 2 * span;
    const start = edge < 2 ? direction(fine.face, u0 + fixed, v0) : direction(fine.face, u0, v0 + fixed);
    const end = edge < 2 ? direction(fine.face, u0 + fixed, v0 + span) : direction(fine.face, u0 + span, v0 + fixed);
    const first = facePlace(coarse.face, ...start)!, last = facePlace(coarse.face, ...end)!;
    const rect = nodeRect(levels, coarse);
    const fixedU = Math.abs(last.u - first.u) < Math.abs(last.v - first.v);
    const side = fixedU ? Number(first.u > rect.u0 + rect.span / 2) : 2 + Number(first.v > rect.v0 + rect.span / 2);
    const lo = fixedU ? (first.v - rect.v0) : (first.u - rect.u0);
    const hi = fixedU ? (last.v - rect.v0) : (last.u - rect.u0);
    const delta = coarse.level - fine.level;
    const segment = Math.round(Math.min(lo, hi) / rect.span * 2 ** delta);
    return [slot & 255, slot >> 8, (delta << 3) | (hi < lo ? 4 : 0) | side, (coarse.face << 5) | segment];
}

function alongEdgeKey(node: SphereNode, edge: number, step: number): string {
    return sphereNodeKey(edge < 2 ? { ...node, iz: node.iz + step } : { ...node, ix: node.ix + step });
}

/** The fine and coarse surfaces must both continue at the same spacing past this endpoint. */
function continuesAt(fine: SphereNode, edge: number, coarse: SphereNode, flags: number, faceSegment: number,
                     end: 0 | 1, drawn: ReadonlyMap<string, SphereNode>): boolean {
    if (!drawn.has(alongEdgeKey(fine, edge, end === 0 ? -1 : 1))) return false;
    const endpoint = (faceSegment & 31) + ((flags & 4) === 0 ? end : 1 - end);
    const segments = 2 ** (coarse.level - fine.level);
    if (endpoint > 0 && endpoint < segments) return true;
    // A peer on the same coarse face shares samples along the adjoining page
    // edge. At a cube corner there may be no such peer.
    return drawn.has(alongEdgeKey(coarse, flags & 3, endpoint === 0 ? -1 : 1));
}

/** Store one coarse paint/normal address per fine edge in spare rows of the height atlas. */
export class PlanetPageJoins {
    static create(table: PageTable): PlanetPageJoins | undefined {
        const rows = pageJoinRows(table, RECORDS);
        return rows ? new PlanetPageJoins(table, rows) : undefined;
    }

    readonly firstRow: number;
    private drawn?: ReadonlyMap<string, SphereNode>;
    private revision = -1;
    private levels = 0;
    private previous?: Uint8Array;
    private next: Uint8Array;

    private constructor(private readonly table: PageTable, rows: number) {
        this.firstRow = table.perRow * PAGE_SIDE;
        this.next = new Uint8Array(table.atlasSize * rows * 4);
    }

    clear(): void {
        this.drawn = undefined;
        this.previous = undefined;
    }

    sync(drawn: ReadonlyMap<string, SphereNode>, levels: number, upload: (y: number, rows: number, data: Uint8Array) => void): void {
        const { table } = this;
        const revision = table.revision;
        if (this.drawn === drawn && this.revision === revision && this.levels === levels) return;
        this.next.fill(0);
        for (const [key, fine] of drawn) {
            const page = table.get(key)!;
            let edge = 0;
            for (const coarse of sphereEdgeNeighbours(levels, fine, drawn, fine.level + 1)) {
                if (coarse) {
                    const other = table.get(sphereNodeKey(coarse))!;
                    const [slotLow, slotHigh, flags, faceSegment] = planetPageJoin(levels, fine, edge, coarse, other.slot);
                    const start = continuesAt(fine, edge, coarse, flags, faceSegment, 0, drawn) ? PLANET_JOIN_CONTINUE_START : 0;
                    const end = continuesAt(fine, edge, coarse, flags, faceSegment, 1, drawn) ? PLANET_JOIN_CONTINUE_END : 0;
                    this.next.set([slotLow, slotHigh, flags | start | end, faceSegment], (page.slot * RECORDS + edge) * 4);
                }
                edge++;
            }
        }
        const old = this.previous;
        uploadPageJoinRows(this.firstRow, table.atlasSize, this.next, old, upload);
        this.previous = this.next;
        this.next = old ?? new Uint8Array(this.next.length);
        this.drawn = drawn;
        this.revision = revision;
        this.levels = levels;
    }
}
