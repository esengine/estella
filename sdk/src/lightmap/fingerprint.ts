// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    fingerprint.ts
 * @brief   What a bake was of, as one short string.
 *
 * The document and world collectors both reduce through here, so they agree on
 * staleness. Entity order does not count.
 */

import type { BakeLight } from './solve';
import type { BakeOptions } from './bake';
import { BAKE_DEFAULTS } from './bake';
import { fnv1a } from '../math/hash';

/** Everything a bake reads, at the grain a fingerprint is taken of. */
export interface BakeInputs {
    surfaces: ReadonlyArray<{
        /** The mesh's project path, or its `builtin:` ref — its identity, not its bytes. */
        mesh: string;
        /** Column-major 4x4 world transform. */
        transform: ArrayLike<number>;
        albedo?: readonly [number, number, number];
        /** The base colour texture's project path, where it has one. */
        texture?: string;
        /** False where the simulation moves it. */
        holdsStill?: boolean;
        /** True where the frame adds the lamps to it, leaving the bake its indirect half. */
        realtimeDirect?: boolean;
        /** Drawn with both faces. */
        twoSided?: boolean;
        /** False where it casts no shadow, so it stops no light in the bake. */
        castsShadows?: boolean;
        /** The material's project path, whose cutoff says how much of it stops a ray. */
        material?: string;
    }>;
    lights: readonly BakeLight[];
    volumes: ReadonlyArray<{
        center: readonly [number, number, number];
        halfExtents: readonly [number, number, number];
        spacing: number;
    }>;
    /** Where each reflection probe stands; a capture depends only on its point. */
    reflections?: ReadonlyArray<readonly [number, number, number]>;
    ambient?: readonly [number, number, number];
    options?: BakeOptions;
}

const num = (v: number | undefined): string => (v === undefined ? '' : String(v));
const nums = (v: ArrayLike<number> | undefined): string =>
    (v === undefined ? '' : Array.from(v).join(','));

/**
 * The fingerprint of one bake's inputs: every value a bake reads and nothing else.
 * Meshes are named by path, not bytes.
 */
export function bakeFingerprint(inputs: BakeInputs): string {
    const opts = { ...BAKE_DEFAULTS, ...inputs.options };
    const lines: string[] = [];
    for (const s of inputs.surfaces) {
        lines.push(`s|${s.mesh}|${nums(s.transform)}|${nums(s.albedo)}|${s.texture ?? ''}`
            + `|${s.holdsStill === false ? 0 : 1}${s.realtimeDirect ? '|d' : ''}`
            + `${s.twoSided ? '|2' : ''}${s.material ? `|m${s.material}` : ''}${s.castsShadows === false ? '|ns' : ''}`);
    }
    for (const l of inputs.lights) {
        lines.push(`l|${l.kind}|${nums(l.position)}|${nums(l.direction)}|${nums(l.color)}`
            + `|${num(l.intensity)}|${num(l.radius)}|${num(l.innerCos)}|${num(l.outerCos)}`
            + `|${num(l.innerRadius)}|${num(l.falloff)}|${num(l.metre)}`
            + `${l.followsEnvironmentSun ? '|sun' : ''}${l.mobility ? `|${l.mobility}` : ''}`
            // A stationary light has its own channel now; a bake from before it did is of something else.
            + `${l.mobility === 'stationary' ? '|lamp' : ''}`);
    }
    for (const v of inputs.volumes) {
        lines.push(`v|${nums(v.center)}|${nums(v.halfExtents)}|${num(v.spacing)}`);
    }
    for (const r of inputs.reflections ?? []) lines.push(`r|${nums(r)}`);
    lines.sort();
    lines.push(`o|${opts.atlasSize}|${opts.texelsPerUnit}|${opts.bounces}|${opts.samples}`
        + `|${opts.probeSamples}|${opts.dilate}|${nums(inputs.ambient ?? opts.ambient)}`
        // Appended only when set, so scenes that never use them keep their fingerprint.
        + (opts.skyOcclusion ? '|skyOcclusion' : '')
        + (opts.probeLevels > 1 ? `|probeLevels=${opts.probeLevels}` : ''));
    const text = lines.join('\n');
    const hex = (v: number): string => v.toString(16).padStart(8, '0');
    return hex(fnv1a(text)) + hex(fnv1a(text, 0x9e3779b9));
}
