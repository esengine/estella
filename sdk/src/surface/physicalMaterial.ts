// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    physicalMaterial.ts
 * @brief   The physical material asset (`.esphysmat`): what a body is made of, as physics and as sound.
 *
 * @details One asset answers every "what is this made of" question: how it grips and bounces (physics), what kind of ground it is
 *          (`surface`, a name a game branches on), and what stepping or striking it sounds like. A terrain layer names one, and so
 *          does a {@link SurfaceMaterial} on any entity, so the answer to "what did that ray hit" has one author.
 */

/** What a physical material file holds, with every field resolved. @experimental */
export interface PhysicalMaterialData {
    friction: number;
    restitution: number;
    /** The kind of ground this is: a short lower-case name (`grass`, `metal`) that a game, a sound or a decal is chosen by. Empty is unnamed. */
    surface: string;
    /** The sound event played when something steps on it; empty is silent. */
    footstep: string;
    /** The sound event played when something strikes it; empty is silent. */
    impact: string;
    /** The prefab spawned where something steps on it (a puff of dust, a splash); empty is none. */
    footstepEffect: string;
    /** The prefab spawned where something strikes it (sparks, a bullet hole, debris); empty is none. */
    impactEffect: string;
    /** What a step on it leaves in a top-down game: `ripple` (a ring), `print` (a footprint), `none` (nothing, even on bare ground), or empty for the walker's own default. */
    trace: SurfaceTrace;
}

/** What a step leaves behind. @experimental */
export type SurfaceTrace = '' | 'none' | 'ripple' | 'print';

const TRACES: readonly SurfaceTrace[] = ['none', 'ripple', 'print'];

const NAME_LIMIT = 64;

function text(value: unknown, limit: number): string {
    return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

/**
 * A physical material read from untrusted JSON. A file with no usable friction and restitution is no material and throws; the rest
 * are optional and absent means empty, so a file written before surfaces existed still reads. @experimental
 */
export function parsePhysicalMaterial(raw: unknown): PhysicalMaterialData {
    const m = raw as Partial<Record<keyof PhysicalMaterialData, unknown>> | null;
    if (!m || typeof m !== 'object' || !Number.isFinite(m.friction) || !Number.isFinite(m.restitution)) throw new Error('Invalid physical material');
    return {
        friction: Math.max(0, m.friction as number),
        restitution: Math.min(1, Math.max(0, m.restitution as number)),
        surface: text(m.surface, NAME_LIMIT),
        footstep: text(m.footstep, 512),
        impact: text(m.impact, 512),
        footstepEffect: text(m.footstepEffect, 512),
        impactEffect: text(m.impactEffect, 512),
        trace: TRACES.find(t => t === m.trace) ?? '',
    };
}
