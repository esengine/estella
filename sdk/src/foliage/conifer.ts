// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { MeshData } from '../asset/meshFormat';

type Read = (i: number, out: number[]) => boolean;
interface Ring { y: number; radius: number; v: number }
interface Section { base: Ring; top: Ring }
export interface Conifer { u: number; stem: Section; tiers: Section[] }

/**
 * On a turned tree painted with a vertical strip, a triangle seen in (radius, height) is a line:
 * from the skirt to the tip of a cone, or between two rings of the trunk. Recover those sections
 * without relying on vertex order, shared indices or a particular number of sides. A tree with an
 * atlas, branches off the axis, or an incomplete skirt needs its authored card instead.
 */
export function coniferSections(mesh: MeshData, position: Read, uv: Read): Conifer | null {
    const height = mesh.aabbMax[1] - mesh.aabbMin[1];
    if (!(height > 0) || mesh.aabbMin[1] !== 0 || !mesh.vertexCount || mesh.indices.length % 3) return null;
    const epsilon = height * 1e-5;
    const same = (a: Ring, b: Ring) => a.y === b.y && Math.abs(a.radius - b.radius) <= epsilon && a.v === b.v;
    const p: number[] = [], tex: number[] = [];
    const rings = [];
    if (!uv(0, tex)) return null;
    const u = tex[0]!;
    for (let i = 0; i < mesh.vertexCount; i++) {
        if (!position(i, p) || !uv(i, tex) || tex[0] !== u) return null;
        rings.push({ y: p[1]!, radius: Math.hypot(p[0]!, p[2]!), v: tex[1]!, angle: Math.atan2(p[0]!, p[2]!) });
    }
    const turn = 2 * Math.PI;
    const sections = new Map<number, Section & { lowerSweep: number; upperSweep: number }>();
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const a = rings[mesh.indices[i]!]!, b = rings[mesh.indices[i + 1]!]!, c = rings[mesh.indices[i + 2]!]!;
        if (a.y === b.y && b.y === c.y) continue; // horizontal cap
        const [left, right, other] = a.y === b.y ? [a, b, c] : b.y === c.y ? [b, c, a] : [c, a, b];
        if (!same(left, right)) return null;
        const [base, top] = left.y < other.y ? [left, other] : [other, left];
        if (base.radius <= epsilon || top.radius > base.radius + epsilon) return null;
        let section = sections.get(base.y);
        if (!section) {
            section = { base, top, lowerSweep: 0, upperSweep: 0 };
            sections.set(base.y, section);
        } else if (!same(section.base, base) || !same(section.top, top)) return null;
        // A closed ring winds once around the axis. On a trunk, check both ends of the strip.
        const arc = right.angle - left.angle;
        const sweep = arc - turn * Math.round(arc / turn);
        if (left === base) section.lowerSweep += sweep;
        else section.upperSweep += sweep;
    }
    const sorted = [...sections.values()].sort((a, b) => a.base.y - b.base.y);
    const closed = (sweep: number) => Math.abs(Math.abs(sweep) - turn) < 1e-4;
    if (sorted.some(s => !closed(s.lowerSweep) || (s.top.radius > epsilon && !closed(s.upperSweep)))) return null;
    const tiers = sorted.filter(s => s.top.radius <= epsilon);
    const trunk = sorted.filter(s => s.top.radius > epsilon);
    if (tiers.length < 2 || !trunk.length || trunk[0]!.base.y !== 0 || tiers[tiers.length - 1]!.top.y !== height) return null;
    for (let i = 1; i < trunk.length; i++) {
        if (!same(trunk[i - 1]!.top, trunk[i]!.base)) return null;
    }
    const stem = { base: trunk[0]!.base, top: trunk[trunk.length - 1]!.top };
    if (stem.top.y < tiers[0]!.base.y || stem.base.radius >= tiers[0]!.base.radius) return null;
    return { u, stem, tiers };
}
