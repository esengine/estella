// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    spineSceneDiagnostics.ts
 * @brief   Why this scene's spine costs what it does, joined from frame metrics and residency facts.
 *
 * Everything is derived at the moment of asking: no counter, clock or state of
 * its own, so it can never disagree with the frame it explains.
 */
import type { SpineVersion } from '../sideModules/registry';
import type { SpineCullingEnvelope } from './spineBounds';
import type { SpinePair } from './prepareSpine';
import type { SpineClipBudget } from './spineMetrics';
import type { MeshBatchVisitor } from '../skeletal/meshBatches';
import type { SpineAbiCounts, SpineByteCounts, SpineFrameMetrics,
              SpineTimeWindow } from './spineMetrics';

/**
 * One residency as a diagnostic reads it: the two proofs and the verdict, so a
 * report can say which proof is missing.
 */
export interface SpineResidencyFacts {
    era: string;
    pair: SpinePair;
    /** Its refcount: entities posed by it, disabled ones included. */
    entities: number;
    culling: SpineCullingEnvelope;
    requiresContinuousWorldPose: boolean;
    mayDefer: boolean;
}

/**
 * The read-only slice of a runtime a report needs. It cannot reach `loadEntity`,
 * so which runtime poses an entity stays the manager's alone
 * (tools/check-spine-lifetimes.mjs).
 */
export interface SpineDiagnosticRuntime {
    readonly version: SpineVersion;
    readonly entityCount: number;
    worldPoseDebt(): number;
    residencies(): SpineResidencyFacts[];
    metrics(): SpineFrameMetrics | null;
    windows(): { pose: SpineTimeWindow; readback: SpineTimeWindow; total: SpineTimeWindow };
}

/** A proof a residency is missing. Both absent is possible; neither is `mayDefer`. */
export type SpineDeferralBlocker = 'no-certificate' | 'stateful-constraints';

/** One loaded skeleton, and whether the entities on it may owe a world pose. */
export interface SpineAssetDiagnostic {
    version: SpineVersion;
    /** The era — one generation of one skeleton+atlas pair. */
    era: string;
    /** The asset's two refs. Never parsed back out of `era`: refs may contain `:`. */
    pair: SpinePair;
    /** The residency's refcount: disabled entities included. */
    entities: number;
    mayDefer: boolean;
    /** What the culling promise amounts to, not the rectangle itself. */
    envelope: SpineCullingEnvelope['kind'];
    /** Empty exactly when `mayDefer`. */
    blockedBy: readonly SpineDeferralBlocker[];
}

/** A frame's posing, summed over every loaded runtime. */
export interface SpinePoseTotals {
    logicalUpdates: number;
    worldMaterializations: number;
    worldAlreadyCurrent: number;
    /** Per (entity, camera): a scene drawn by two cameras extracts twice. */
    meshExtractions: number;
    /** Per (entity, camera): camera declines, not entities culled. */
    renderCulled: number;
}

export interface SpineWindowStats {
    last: number;
    p50: number;
    p95: number;
    max: number;
}

/** One runtime's recent frames. Per runtime because percentiles do not add. */
export interface SpineRuntimeTiming {
    version: SpineVersion;
    /** Completed frames behind these numbers. */
    frames: number;
    pose: SpineWindowStats;
    readback: SpineWindowStats;
    total: SpineWindowStats;
}

export type SpineFindingCode =
    /** Nothing is counting, so every per-frame number below is zero. */
    | 'not-observing'
    /** Assets a culling contract would unlock. */
    | 'no-certificate'
    /** Assets no contract can unlock: their world pose carries state. */
    | 'stateful-constraints'
    /** Deferral is permitted but everything was wanted this frame. */
    | 'nothing-deferred'
    | 'deferral-working';

/** A statement about the scene, with the numbers that justify it. Wording lives
 *  in {@link formatSpineDiagnostics}, so a panel can say it its own way. */
export interface SpineFinding {
    code: SpineFindingCode;
    entities: number;
    /** Eras, for findings about assets; otherwise empty. */
    assets: readonly string[];
}

export interface SpineSceneDiagnostics {
    /** False when no runtime is counting; the per-frame numbers are then zero. */
    observing: boolean;
    /** The newest frame any runtime has begun. */
    frame: number;
    entities: number;
    /** Enabled entities owing a world pose; after submit, what the frame did not resolve. */
    worldPoseDebt: number;
    /** Entities whose residency permits owing one at all. */
    deferrable: number;
    assets: SpineAssetDiagnostic[];
    runtimes: SpineRuntimeTiming[];
    pose: SpinePoseTotals;
    geometry: { meshBatches: number; vertices: number; indices: number };
    abi: SpineAbiCounts;
    bytes: SpineByteCounts;
    /** Milliseconds, summed across runtimes; `readback` covers every camera. */
    time: { pose: number; readback: number; total: number };
    findings: SpineFinding[];
}

function windowStats(window: SpineTimeWindow): SpineWindowStats {
    const { last, p50, p95, max } = window.stats();
    return { last, p50, p95, max };
}

function blockersOf(facts: SpineResidencyFacts): SpineDeferralBlocker[] {
    const blockers: SpineDeferralBlocker[] = [];
    if (facts.requiresContinuousWorldPose) blockers.push('stateful-constraints');
    if (facts.culling.kind !== 'certified') blockers.push('no-certificate');
    return blockers;
}

/**
 * Read every loaded runtime and say what the scene's spine is doing.
 * `observing` comes from the manager, not from metrics objects existing: a scene
 * with no runtime loaded yet can already be observed.
 */
export function spineSceneDiagnostics(
    runtimes: Iterable<SpineDiagnosticRuntime>, observing: boolean,
): SpineSceneDiagnostics {
    const assets: SpineAssetDiagnostic[] = [];
    const timings: SpineRuntimeTiming[] = [];
    const pose: SpinePoseTotals = {
        logicalUpdates: 0, worldMaterializations: 0, worldAlreadyCurrent: 0,
        meshExtractions: 0, renderCulled: 0,
    };
    const geometry = { meshBatches: 0, vertices: 0, indices: 0 };
    const abi: SpineAbiCounts = {
        pose: 0, world: 0, batchCount: 0, vertexCount: 0, indexCount: 0,
        batchData: 0, batchColor: 0, malloc: 0, free: 0, submit: 0,
    };
    const bytes: SpineByteCounts = { wasmRead: 0, coreWrite: 0, scratchAllocated: 0 };
    const time = { pose: 0, readback: 0, total: 0 };
    let frame = 0;
    let entities = 0;
    let worldPoseDebt = 0;
    let deferrable = 0;

    for (const runtime of runtimes) {
        entities += runtime.entityCount;
        worldPoseDebt += runtime.worldPoseDebt();
        for (const facts of runtime.residencies()) {
            if (facts.mayDefer) deferrable += facts.entities;
            assets.push({
                version: runtime.version, era: facts.era, pair: facts.pair,
                entities: facts.entities,
                mayDefer: facts.mayDefer, envelope: facts.culling.kind,
                blockedBy: blockersOf(facts),
            });
        }
        const m = runtime.metrics();
        if (!m) continue;
        const w = runtime.windows();
        timings.push({
            version: runtime.version, frames: w.total.size,
            pose: windowStats(w.pose), readback: windowStats(w.readback),
            total: windowStats(w.total),
        });
        frame = Math.max(frame, m.frame);
        pose.logicalUpdates += m.pose.logicalUpdates;
        pose.worldMaterializations += m.pose.worldMaterializations;
        pose.worldAlreadyCurrent += m.pose.worldAlreadyCurrent;
        pose.meshExtractions += m.pose.meshExtractions;
        pose.renderCulled += m.pose.renderCulled;
        geometry.meshBatches += m.meshBatches;
        geometry.vertices += m.vertices;
        geometry.indices += m.indices;
        for (const key of Object.keys(abi) as Array<keyof SpineAbiCounts>) abi[key] += m.abi[key];
        for (const key of Object.keys(bytes) as Array<keyof SpineByteCounts>) {
            bytes[key] += m.bytes[key];
        }
        time.pose += m.time.pose;
        time.readback += m.time.readback;
        time.total += m.time.total;
    }

    assets.sort((a, b) => b.entities - a.entities || (a.era < b.era ? -1 : a.era > b.era ? 1 : 0));
    return {
        observing, frame, entities, worldPoseDebt, deferrable, assets,
        runtimes: timings, pose, geometry, abi, bytes, time,
        findings: findingsOf(observing, entities, worldPoseDebt, deferrable, assets),
    };
}

/** Actionable findings first. */
const FINDING_ORDER: readonly SpineFindingCode[] = [
    'not-observing', 'no-certificate', 'stateful-constraints',
    'nothing-deferred', 'deferral-working',
];

function findingsOf(
    observing: boolean, entities: number, worldPoseDebt: number, deferrable: number,
    assets: readonly SpineAssetDiagnostic[],
): SpineFinding[] {
    const found: SpineFinding[] = [];
    if (!observing) found.push({ code: 'not-observing', entities, assets: [] });

    // Only assets a certificate would unlock: certifying a stateful one changes nothing.
    const uncertified = assets.filter(a =>
        a.blockedBy.includes('no-certificate') && !a.blockedBy.includes('stateful-constraints'));
    if (uncertified.length > 0) {
        found.push({
            code: 'no-certificate',
            entities: uncertified.reduce((n, a) => n + a.entities, 0),
            assets: uncertified.map(a => a.era),
        });
    }

    const stateful = assets.filter(a => a.blockedBy.includes('stateful-constraints'));
    if (stateful.length > 0) {
        found.push({
            code: 'stateful-constraints',
            entities: stateful.reduce((n, a) => n + a.entities, 0),
            assets: stateful.map(a => a.era),
        });
    }

    if (observing && deferrable > 0) {
        found.push(worldPoseDebt > 0
            ? { code: 'deferral-working', entities: worldPoseDebt, assets: [] }
            : { code: 'nothing-deferred', entities: deferrable, assets: [] });
    }
    return found.sort((a, b) => FINDING_ORDER.indexOf(a.code) - FINDING_ORDER.indexOf(b.code));
}

function ms(value: number): string {
    return `${value.toFixed(2)}ms`;
}

function bytesOf(value: number): string {
    if (value < 1024) return `${value}B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)}KB`;
    return `${(value / (1024 * 1024)).toFixed(1)}MB`;
}

function count(n: number, one: string, many = `${one}s`): string {
    return `${n} ${n === 1 ? one : many}`;
}

function entities(n: number): string {
    return count(n, 'entity', 'entities');
}

function sentence(finding: SpineFinding): string {
    const across = finding.assets.length > 0
        ? ` across ${count(finding.assets.length, 'asset')} (${finding.assets.join(', ')})`
        : '';
    switch (finding.code) {
        case 'not-observing':
            return 'nothing is counting — call observe(true) and read this again after a frame.';
        case 'no-certificate':
            return `${entities(finding.entities)}`
                 + `${across} resolve a world pose every frame because nothing certified their`
                 + ' extent. Scan the asset and record a culling contract to let them skip it'
                 + ' while no camera wants them.';
        case 'stateful-constraints':
            return `${entities(finding.entities)}`
                 + `${across} can never defer: their world pose carries state across frames,`
                 + ' which no culling contract changes.';
        case 'nothing-deferred':
            return `${entities(finding.entities)} may defer`
                 + ' and none did — every one of them was wanted this frame, so this cost is work'
                 + ' being consumed rather than opportunity being missed.';
        case 'deferral-working':
            return `${count(finding.entities, 'world pose')} went unresolved — work this frame`
                 + ' did not do.';
    }
}

function wrapped(prefix: string, text: string, width = 78): string[] {
    const indent = ' '.repeat(prefix.length);
    const lines: string[] = [];
    let line = '';
    for (const word of text.split(' ')) {
        if (line === '') {
            line = (lines.length === 0 ? prefix : indent) + word;
        } else if (line.length + 1 + word.length > width) {
            lines.push(line);
            line = indent + word;
        } else {
            line += ` ${word}`;
        }
    }
    if (line !== '') lines.push(line);
    return lines;
}

/** The report as text, for a console or an overlay. */
export function formatSpineDiagnostics(d: SpineSceneDiagnostics): string {
    const lines: string[] = [
        `spine — frame ${d.frame}, ${entities(d.entities)} across ${count(d.assets.length, 'asset')}`,
        `  time      pose ${ms(d.time.pose)}   readback ${ms(d.time.readback)}`
        + `   total ${ms(d.time.total)}`,
        `  world     ${d.pose.worldMaterializations} resolved, ${d.worldPoseDebt} unresolved,`
        + ` ${d.pose.worldAlreadyCurrent} already current`,
        `  logical   ${d.pose.logicalUpdates} advances`,
        `  draw      ${d.pose.meshExtractions} extracted, ${d.pose.renderCulled} camera declines`,
        `  geometry  ${d.geometry.meshBatches} batches, ${d.geometry.vertices} vertices,`
        + ` ${d.geometry.indices} indices`,
        `  bytes     ${bytesOf(d.bytes.wasmRead)} out of the modules,`
        + ` ${bytesOf(d.bytes.coreWrite)} into the core`,
        `  crossings ${d.abi.pose} pose, ${d.abi.world} world, ${d.abi.batchData} batch data,`
        + ` ${d.abi.submit} submit`,
    ];
    for (const t of d.runtimes) {
        lines.push(`  ${t.version.padEnd(9)} ${t.frames} frames — total`
                 + ` p50 ${ms(t.total.p50)}  p95 ${ms(t.total.p95)}  max ${ms(t.total.max)}`);
    }
    lines.push('');
    for (const asset of d.assets) {
        const why = asset.mayDefer ? 'may defer' : `always resolves — ${asset.blockedBy.join(', ')}`;
        lines.push(`  ${asset.era.padEnd(28)} ${String(asset.entities).padStart(6)}`
                 + `  ${asset.version.padEnd(4)} ${why}`);
    }
    if (d.findings.length > 0) lines.push('');
    for (const finding of d.findings) lines.push(...wrapped('  * ', sentence(finding)));
    return lines.join('\n');
}

/**
 * One skeleton an editor poses itself, outside the frame's tick and submit. Its
 * batch walk is the same one scene entities use, so the preview draws the same.
 */
export interface SpinePreviewInstance {
    animations(): string[];
    skins(): string[];
    /** Start `animation` from its beginning, unlooped; the caller owns the clock. */
    play(animation: string): void;
    setSkin(skin: string): void;
    advance(dt: number): void;
    duration(animation: string): number;
    /** What clipping costs in the current pose. */
    clipBudget(): SpineClipBudget | null;
    forEachMeshBatch(visit: MeshBatchVisitor): void;
    dispose(): void;
}
