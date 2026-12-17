// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    procPreview.ts
 * @brief   A rules graph editor's preview: one node's output (or the whole graph's) drawn from above, with a report.
 *
 * DOM-free, so the editor runs it in a worker; the land arrives as baked heights, not a file to read.
 */
import { ProcCache, runProc, type ProcProbe } from './procEval';
import { renderProcItems } from './procView';
import { ProcBuildError, validateProcSource } from './procSource';

/** `n` by `n` world heights, row by row from the least z. */
export interface ProcLandField {
    /** Identifies the bake, so a cache knows when the ground changed. */
    key: string;
    n: number;
    size: [number, number];
    center: [number, number];
    heights: Float32Array;
}

/** Bilinear, clamped at the edge; world units in and out. */
export function sampleLandField(field: ProcLandField): (x: number, z: number) => number {
    const { n, heights } = field;
    const [sx, sz] = field.size, [cx, cz] = field.center;
    return (x, z) => {
        const fx = Math.min(Math.max(((x - cx) / sx + 0.5) * (n - 1), 0), n - 1);
        const fz = Math.min(Math.max(((z - cz) / sz + 0.5) * (n - 1), 0), n - 1);
        const x0 = Math.min(Math.floor(fx), n - 2), z0 = Math.min(Math.floor(fz), n - 2);
        const tx = fx - x0, tz = fz - z0;
        const at = (i: number, j: number): number => heights[j * n + i]!;
        const top = at(x0, z0) * (1 - tx) + at(x0 + 1, z0) * tx, bottom = at(x0, z0 + 1) * (1 - tx) + at(x0 + 1, z0 + 1) * tx;
        return top * (1 - tz) + bottom * tz;
    };
}

export interface ProcPreviewRequest {
    /** As the editor holds it, saved or not. */
    source: unknown;
    /** Null draws the whole output. */
    probe: ProcProbe | null;
    /** Pixels along the longer side. */
    size: number;
}

export type ProcPreviewAnswer =
    | {
        ok: true; width: number; height: number; rgba: Uint8Array; plots: number; parts: number; ms: number;
        warnings: string[]; counts: Record<string, { plots: number; parts: number }>;
        /** A probe inside a component: how many plots ran it (the picture shows the first). */
        probeUses?: number;
        cache?: { ran: number; reused: number };
    }
    | { ok: false; error: string; node: string | null; fault?: string };

/** A graph that does not run answers why and which node; a fault beneath the graph is thrown, so it reaches a log whole. */
export function previewProcSource(request: ProcPreviewRequest, land: ProcLandField | null, cache: ProcCache): ProcPreviewAnswer {
    let source;
    try {
        source = validateProcSource(JSON.parse(JSON.stringify(request.source)));
    } catch (e) {
        if (e instanceof ProcBuildError) return { ok: false, error: e.message, node: e.node };
        throw e;
    }
    const unit = source.unit ?? 1;
    let ground: ((x: number, z: number) => number) | undefined;
    if (source.land) {
        if (!land) return { ok: false, error: `the land ${source.land} is not read yet`, node: null };
        const world = sampleLandField(land);
        ground = (x, z) => world(x * unit, z * unit) / unit;
    }
    const t0 = performance.now();
    let result;
    try {
        result = runProc(source, { ground, groundKey: land ? `${land.key}|${unit}` : '' }, { probe: request.probe, cache });
    } catch (e) {
        if (!(e instanceof ProcBuildError)) throw e;
        // A graph mistake is the author's to read; a fault beneath it (a TypeError) keeps its stack for a log.
        let root: unknown = e;
        while (root instanceof Error && root.cause) root = root.cause;
        const fault = root instanceof Error && !(root instanceof ProcBuildError) && root.name !== 'Error' ? root.stack ?? String(root) : undefined;
        return { ok: false, error: e.message, node: e.node, ...(fault ? { fault } : {}) };
    }
    const ms = Math.round(performance.now() - t0);
    const items = request.probe ? result.probe ?? [] : result.groups.flatMap((g) => g.parts);
    const plan = renderProcItems(items, { size: request.size });
    const counts: Record<string, { plots: number; parts: number }> = {};
    for (const n of result.report.nodes) counts[n.id] = { plots: n.plots, parts: n.parts };
    const plots = items.filter((it) => it.kind === 'plot').length;
    return {
        ok: true, width: plan.width, height: plan.height, rgba: plan.rgba, plots, parts: items.length - plots, ms,
        warnings: result.report.warnings, counts,
        ...(result.probeUses !== undefined ? { probeUses: result.probeUses } : {}),
        ...(result.cache ? { cache: result.cache } : {}),
    };
}
