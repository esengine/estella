// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    planetRecipe.ts
 * @brief   A planet's ground written down as data: steps of shape and rules of paint, read by the engine's own generator.
 *
 * @details A planet's provider is code a game registers, so a planet could only be seen once a game ran: an editor showed nothing, and a tool
 *          that writes files could not make one. A recipe (a `.planet.json` file a Planet names in `recipe`) is the same ground as data. Its
 *          steps add up to the height in order, each a function of a direction from the centre: broad noise, ridged ranges, craters, terraces
 *          and dunes, each kept to where its `where` says (between heights, under a noise). Its paint rules put layers 1 to 3 where their own
 *          `where` holds (heights, slopes, a noise); layer 0 has what is left.
 *
 *          Lengths are world units, or the recipe's `unit` of them (100 in a project of a hundred units a metre writes metres), as a land
 *          source's are. The sampler below holds everything it uses inside it, so the same function is the worker's: a recipe's provider sends
 *          its text and the recipe to the worker pool, and a planet is made off the main thread wherever it is opened.
 */

import { lakeTangents, type PlanetLake, type PlanetProvider, type PlanetRegion, type PlanetSamples } from './planetProvider';

/** Where a step acts or a layer lies: between heights (world units above the radius), on slopes (degrees), under a noise. */
export interface PlanetRecipeWhere {
    above?: number;
    below?: number;
    /** How far a height bound fades, in recipe lengths (default a tenth of the gap it bounds, at least one unit). */
    fade?: number;
    steeper?: number;
    gentler?: number;
    /** A patchy cover: `scale` the size of its patches, `cover` how much of the ground it covers (0 to 1), `soft` how soft its edges are. */
    noise?: { scale: number; cover: number; soft?: number; seed?: number };
}

/** A step of shape. Heights are added in order; a terrace snaps what is there so far. */
export type PlanetRecipeStep =
    | { op: 'noise'; amplitude: number; scale: number; octaves?: number; seed?: number; warp?: number; where?: PlanetRecipeWhere }
    | { op: 'ridges'; amplitude: number; scale: number; octaves?: number; seed?: number; where?: PlanetRecipeWhere }
    | { op: 'craters'; spacing: number; radius: [number, number]; depth: number; rim?: number; chance?: number; seed?: number; where?: PlanetRecipeWhere }
    | { op: 'terraces'; step: number; sharpness?: number; amount?: number; where?: PlanetRecipeWhere }
    | { op: 'dunes'; amplitude: number; wavelength: number; seed?: number; where?: PlanetRecipeWhere };

/** A layer (1 to 3) laid where its `where` holds, over what the rules before it laid. Layer 0 is what no rule covers. */
export interface PlanetRecipePaint { layer: 1 | 2 | 3; where: PlanetRecipeWhere; amount?: number }

export interface PlanetRecipe {
    version?: number;
    /** World units in a recipe length (default 1). */
    unit?: number;
    shape: PlanetRecipeStep[];
    paint?: PlanetRecipePaint[];
    /**
     * Water in some of the craters: `chance` of a crater holding a lake (0 to 1), filled `fill` of the way from its floor to where it would spill over
     * its lowest rim (default 0.85). A crater shallower than `least` (recipe lengths, default 1) holds none.
     */
    lakes?: { chance: number; fill?: number; least?: number; seed?: number };
}

/**
 * The ground of a recipe in the directions asked: heights in world units above the radius, four layer weights a sample. Everything it uses is
 * defined inside it: its text is what a worker runs.
 */
export function samplePlanetRecipe(recipe: PlanetRecipe, region: PlanetRegion): PlanetSamples {
    const unit = recipe.unit && recipe.unit > 0 ? recipe.unit : 1;
    const baseSeed = region.seed | 0;
    const hash = (x: number, y: number, z: number, s: number): number => {
        let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x1b873593) ^ Math.imul(s, 0x9e3779b1);
        h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const noise = (px: number, py: number, pz: number, s: number): number => {
        const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
        const fx = px - ix, fy = py - iy, fz = pz - iz;
        const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10), uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
        const a = hash(ix, iy, iz, s), b = hash(ix + 1, iy, iz, s), c = hash(ix, iy + 1, iz, s), d = hash(ix + 1, iy + 1, iz, s);
        const e = hash(ix, iy, iz + 1, s), f = hash(ix + 1, iy, iz + 1, s), g = hash(ix, iy + 1, iz + 1, s), k = hash(ix + 1, iy + 1, iz + 1, s);
        const x0 = a + (b - a) * ux, x1 = c + (d - c) * ux, x2 = e + (f - e) * ux, x3 = g + (k - g) * ux;
        const y0 = x0 + (x1 - x0) * uy, y1 = x2 + (x3 - x2) * uy;
        return (y0 + (y1 - y0) * uz) * 2 - 1;
    };
    const fbm = (px: number, py: number, pz: number, octaves: number, s: number): number => {
        let sum = 0, amp = 0.5, total = 0;
        for (let o = 0; o < octaves; o++) {
            sum += amp * noise(px, py, pz, s + o * 131);
            total += amp;
            amp *= 0.5;
            px = px * 2.03 + 17.1; py = py * 2.03 + 3.7; pz = pz * 2.03 + 9.3;
        }
        return sum / total;
    };
    const ridged = (px: number, py: number, pz: number, octaves: number, s: number): number => {
        let sum = 0, amp = 0.5, total = 0, weight = 1;
        for (let o = 0; o < octaves; o++) {
            const r = 1 - Math.abs(noise(px, py, pz, s + o * 131));
            const v = r * r * weight;
            weight = Math.min(1, v * 2);
            sum += amp * v;
            total += amp;
            amp *= 0.5;
            px = px * 2.11 + 5.3; py = py * 2.11 + 11.9; pz = pz * 2.11 + 2.1;
        }
        return sum / total;
    };
    const smooth = (a: number, b: number, v: number): number => {
        if (b === a) return v >= a ? 1 : 0;
        const t = Math.min(Math.max((v - a) / (b - a), 0), 1);
        return t * t * (3 - 2 * t);
    };
    /** How much of a `where` holds at a point: its height bounds and its noise (slopes are the paint's, read where the slope is known). */
    const within = (w: PlanetRecipeWhere | undefined, x: number, y: number, z: number, h: number, slopeDeg: number): number => {
        if (!w) return 1;
        let m = 1;
        if (w.above !== undefined || w.below !== undefined) {
            const lo = w.above !== undefined ? w.above * unit : -Infinity, hi = w.below !== undefined ? w.below * unit : Infinity;
            const gap = Number.isFinite(lo) && Number.isFinite(hi) ? hi - lo : 0;
            const fade = Math.max(w.fade !== undefined ? w.fade * unit : gap > 0 ? gap * 0.1 : 10 * unit, 1e-6);
            if (Number.isFinite(lo)) m *= smooth(lo - fade * 0.5, lo + fade * 0.5, h);
            if (Number.isFinite(hi)) m *= 1 - smooth(hi - fade * 0.5, hi + fade * 0.5, h);
        }
        if (w.steeper !== undefined) m *= smooth(w.steeper - 4, w.steeper + 4, slopeDeg);
        if (w.gentler !== undefined) m *= 1 - smooth(w.gentler - 4, w.gentler + 4, slopeDeg);
        if (w.noise && m > 0) {
            const sc = Math.max(w.noise.scale * unit, 1e-6), soft = Math.max(w.noise.soft ?? 0.3, 1e-3);
            const v = fbm(x / sc, y / sc, z / sc, 3, baseSeed + (w.noise.seed ?? 7)) * 0.5 + 0.5;
            const cut = 1 - Math.min(Math.max(w.noise.cover, 0), 1);
            m *= smooth(cut - soft * 0.5, cut + soft * 0.5, v);
        }
        return m;
    };
    const r = region.radius;
    const steps = recipe.shape ?? [];
    /** The height above the radius at a unit direction. */
    const heightAt = (dx: number, dy: number, dz: number): number => {
        const x = dx * r, y = dy * r, z = dz * r;
        let h = 0;
        for (const step of steps) {
            const s = baseSeed + (('seed' in step && step.seed) || 0) * 7919;
            if (step.op === 'noise') {
                const sc = step.scale * unit;
                let wx = x, wy = y, wz = z;
                if (step.warp) {
                    const amount = step.warp * sc;
                    wx += amount * fbm(x / sc + 31.7, y / sc - 8.2, z / sc + 4.4, 3, s + 11);
                    wy += amount * fbm(x / sc - 12.3, y / sc + 5.1, z / sc + 9.9, 3, s + 23);
                    wz += amount * fbm(x / sc + 7.7, y / sc + 2.2, z / sc - 6.6, 3, s + 37);
                }
                h += step.amplitude * unit * fbm(wx / sc, wy / sc, wz / sc, step.octaves ?? 5, s) * within(step.where, x, y, z, h, 0);
            } else if (step.op === 'ridges') {
                const sc = step.scale * unit;
                const v = ridged(x / sc, y / sc, z / sc, step.octaves ?? 6, s);
                h += step.amplitude * unit * v * v * within(step.where, x, y, z, h, 0);
            } else if (step.op === 'craters') {
                const sp = step.spacing * unit, rim = step.rim ?? 0.25, chance = step.chance ?? 0.6;
                const rmin = step.radius[0] * unit, rmax = step.radius[1] * unit, depth = step.depth * unit;
                const cx = Math.floor(x / sp), cy = Math.floor(y / sp), cz = Math.floor(z / sp);
                let dent = 0;
                for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
                    const gx = cx + i, gy = cy + j, gz = cz + k;
                    if (hash(gx, gy, gz, s + 1) > chance) continue;
                    const px = (gx + hash(gx, gy, gz, s + 2)) * sp, py = (gy + hash(gx, gy, gz, s + 3)) * sp, pz = (gz + hash(gx, gy, gz, s + 4)) * sp;
                    // Only a crater whose middle lies near the ground: the cells cut through the sphere's shell.
                    const len = Math.hypot(px, py, pz);
                    if (Math.abs(len - r) > sp) continue;
                    const cr = rmin + (rmax - rmin) * hash(gx, gy, gz, s + 5);
                    const d = Math.hypot(x - px * r / len, y - py * r / len, z - pz * r / len) / cr;
                    if (d >= 1.6) continue;
                    // A bowl to the rim, a raised lip just outside it, nothing beyond.
                    const bowl = d < 1 ? (d * d - 1) : 0;
                    const lip = rim * Math.exp(-((d - 1) * (d - 1)) / 0.045);
                    const scaleDepth = depth * (cr / Math.max(rmax, 1e-6));
                    dent += (bowl + lip) * scaleDepth;
                }
                h += dent * within(step.where, x, y, z, h, 0);
            } else if (step.op === 'terraces') {
                const st = step.step * unit;
                const t = h / st, floor = Math.floor(t), part = t - floor;
                const sharp = step.sharpness ?? 0.7;
                const snapped = (floor + smooth(sharp * 0.5, 1 - sharp * 0.25 + 0.25, part)) * st;
                h += (snapped - h) * (step.amount ?? 0.8) * within(step.where, x, y, z, h, 0);
            } else if (step.op === 'dunes') {
                const wl = step.wavelength * unit;
                const bend = fbm(x / (wl * 6), y / (wl * 6), z / (wl * 6), 3, s + 3) * wl * 2.5;
                const phase = (x * 0.8 + z * 0.6 + y * 0.3 + bend) / wl;
                const crest = 1 - Math.abs(Math.sin(phase * Math.PI));
                h += step.amplitude * unit * crest * crest * within(step.where, x, y, z, h, 0);
            }
        }
        return h;
    };
    const count = region.count, dirs = region.directions;
    const heights = new Float32Array(count), paint = new Float32Array(count * 4);
    const rules = recipe.paint ?? [];
    // Slope by the height a metre or so to two sides: the same reach at every radius, in world units.
    const reachLen = Math.max(unit * 2, r * 1e-6);
    const reach = reachLen / r;
    for (let i = 0; i < count; i++) {
        const dx = dirs[i * 3]!, dy = dirs[i * 3 + 1]!, dz = dirs[i * 3 + 2]!;
        const h = heightAt(dx, dy, dz);
        heights[i] = h;
        let w0 = 1, w1 = 0, w2 = 0, w3 = 0;
        if (rules.length) {
            let ax = Math.abs(dx) < 0.9 ? 1 : 0, ay = ax ? 0 : 1, az = 0;
            const dot = ax * dx + ay * dy + az * dz;
            ax -= dx * dot; ay -= dy * dot; az -= dz * dot;
            const al = Math.hypot(ax, ay, az) || 1;
            ax /= al; ay /= al; az /= al;
            const bx = dy * az - dz * ay, by = dz * ax - dx * az, bz = dx * ay - dy * ax;
            const hu = heightAt(dx + ax * reach, dy + ay * reach, dz + az * reach), hv = heightAt(dx + bx * reach, dy + by * reach, dz + bz * reach);
            const slopeDeg = Math.atan(Math.hypot(hu - h, hv - h) / reachLen) * 180 / Math.PI;
            const x = dx * r, y = dy * r, z = dz * r;
            for (const rule of rules) {
                const m = within(rule.where, x, y, z, h, slopeDeg) * Math.min(Math.max(rule.amount ?? 1, 0), 1);
                if (m <= 0) continue;
                // Each rule lays its layer over what is there: the others give up that share.
                w0 *= 1 - m; w1 *= 1 - m; w2 *= 1 - m; w3 *= 1 - m;
                if (rule.layer === 1) w1 += m; else if (rule.layer === 2) w2 += m; else w3 += m;
            }
        }
        const sum = w0 + w1 + w2 + w3 || 1;
        paint[i * 4] = w0 / sum; paint[i * 4 + 1] = w1 / sum; paint[i * 4 + 2] = w2 / sum; paint[i * 4 + 3] = w3 / sum;
    }
    return { heights, paint };
}

/** How many ways round a lake its shore is found along, and how many steps out along each. */
const LAKE_WAYS = 24;
const LAKE_STEPS = 12;
/** How far out from a crater's middle its shore is looked for, in crater radii. */
const LAKE_REACH = 1.7;
/** How many craters' shores are looked for between two frames. */
const LAKES_A_SLICE = 4;

/**
 * The lakes a recipe's `lakes` puts in its craters: each crater that holds one is filled from its floor toward its lowest rim, the height water would
 * spill over, and its shore is where the ground rises over that level along each way out. Craters lie in the same cells as the sampler lays them,
 * so a lake is in the crater it is drawn in.
 */
export function planetRecipeLakes(recipe: PlanetRecipe, seed: number, radius: number): PlanetLake[] {
    return planetRecipeLakesIn(recipe, seed, radius, planetRecipeCraterLakes(recipe, seed, radius));
}

/** The craters of a recipe that its `lakes` fill: the direction of each middle and its radius, before their shores are looked for. */
export function planetRecipeCraterLakes(recipe: PlanetRecipe, seed: number, radius: number): { d: [number, number, number]; cr: number }[] {
    const spec = recipe.lakes;
    if (!spec || !(spec.chance > 0)) return [];
    const unit = recipe.unit && recipe.unit > 0 ? recipe.unit : 1;
    // The sampler's hash: the same cells, the same craters.
    const hash = (x: number, y: number, z: number, s: number): number => {
        let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x1b873593) ^ Math.imul(s, 0x9e3779b1);
        h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const baseSeed = seed | 0, r = radius;
    const found: { d: [number, number, number]; cr: number }[] = [];
    for (const step of recipe.shape ?? []) {
        if (step.op !== 'craters') continue;
        const s = baseSeed + (step.seed ?? 0) * 7919;
        const sp = step.spacing * unit, chance = step.chance ?? 0.6;
        const rmin = step.radius[0] * unit, rmax = step.radius[1] * unit;
        const n = Math.ceil((r + sp) / sp) + 1;
        for (let gx = -n; gx <= n; gx++) for (let gy = -n; gy <= n; gy++) for (let gz = -n; gz <= n; gz++) {
            if (hash(gx, gy, gz, s + 1) > chance) continue;
            const px = (gx + hash(gx, gy, gz, s + 2)) * sp, py = (gy + hash(gx, gy, gz, s + 3)) * sp, pz = (gz + hash(gx, gy, gz, s + 4)) * sp;
            const len = Math.hypot(px, py, pz);
            if (!(len > 0) || Math.abs(len - r) > sp) continue;
            if (hash(gx, gy, gz, s + 6 + (spec.seed ?? 0) * 31) >= spec.chance) continue;
            found.push({ d: [px / len, py / len, pz / len], cr: rmin + (rmax - rmin) * hash(gx, gy, gz, s + 5) });
        }
    }
    return found;
}

/** The lakes in `found` (some of {@link planetRecipeCraterLakes}): each filled toward its lowest rim, its shore where the ground rises over it. */
export function planetRecipeLakesIn(recipe: PlanetRecipe, seed: number, radius: number, found: readonly { d: [number, number, number]; cr: number }[]): PlanetLake[] {
    const spec = recipe.lakes;
    if (!spec || !found.length) return [];
    const unit = recipe.unit && recipe.unit > 0 ? recipe.unit : 1;
    const r = radius;
    // Every crater's middle and its ways out, read in one go.
    const per = 1 + LAKE_WAYS * LAKE_STEPS;
    const dirs = new Float32Array(found.length * per * 3);
    const at = (i: number, k: number, x: number, y: number, z: number): void => {
        const len = Math.hypot(x, y, z);
        dirs.set([x / len, y / len, z / len], (i * per + k) * 3);
    };
    found.forEach(({ d, cr }, i) => {
        const [a, b] = lakeTangents(d);
        at(i, 0, d[0], d[1], d[2]);
        for (let w = 0; w < LAKE_WAYS; w++) {
            const t = (w / LAKE_WAYS) * Math.PI * 2, c = Math.cos(t), sn = Math.sin(t);
            for (let j = 0; j < LAKE_STEPS; j++) {
                const angle = (cr * LAKE_REACH * (j + 1) / LAKE_STEPS) / r;
                const along = Math.sin(angle), up = Math.cos(angle);
                at(i, 1 + w * LAKE_STEPS + j, d[0] * up + (a[0] * c + b[0] * sn) * along, d[1] * up + (a[1] * c + b[1] * sn) * along, d[2] * up + (a[2] * c + b[2] * sn) * along);
            }
        }
    });
    const heights = samplePlanetRecipe(recipe, { world: '', seed, version: 1, radius, directions: dirs, count: found.length * per }).heights;
    const fill = Math.min(Math.max(spec.fill ?? 0.85, 0), 1), least = (spec.least ?? 1) * unit;
    const lakes: PlanetLake[] = [];
    found.forEach(({ d, cr }, i) => {
        const h = (k: number): number => heights[i * per + k]!;
        const floor = h(0);
        // The rim water would spill over: along each way the highest ground before the reach ends; the lowest of those.
        let spill = Infinity;
        for (let w = 0; w < LAKE_WAYS; w++) {
            let top = -Infinity;
            for (let j = 0; j < LAKE_STEPS; j++) top = Math.max(top, h(1 + w * LAKE_STEPS + j));
            spill = Math.min(spill, top);
        }
        if (!(spill - floor >= least)) return;
        const level = floor + (spill - floor) * fill;
        const shore: number[] = [];
        for (let w = 0; w < LAKE_WAYS; w++) {
            // Out to the first step whose ground is over the water: the edge is under the ground.
            let j = 0;
            while (j < LAKE_STEPS - 1 && h(1 + w * LAKE_STEPS + j) <= level) j++;
            // Read along the radius; measured on the water's own sphere, as it is drawn.
            shore.push((cr * LAKE_REACH * (j + 1) / LAKE_STEPS) * (r + level) / r);
        }
        lakes.push({ direction: d, level, shore });
    });
    return lakes;
}

/** The least and most height a recipe can make: every step at its furthest, so the GPU's encoding never clips the ground. */
export function planetRecipeRange(recipe: PlanetRecipe): [number, number] {
    const unit = recipe.unit && recipe.unit > 0 ? recipe.unit : 1;
    let lo = 0, hi = 0;
    for (const step of recipe.shape ?? []) {
        if (step.op === 'noise') { lo -= Math.abs(step.amplitude) * unit; hi += Math.abs(step.amplitude) * unit; }
        else if (step.op === 'ridges' || step.op === 'dunes') { if (step.amplitude >= 0) hi += step.amplitude * unit; else lo += step.amplitude * unit; }
        // Overlapping craters can stack a few deep.
        else if (step.op === 'craters') { lo -= Math.abs(step.depth) * unit * 3; hi += Math.abs(step.depth) * unit * (step.rim ?? 0.25) * 3; }
        else if (step.op === 'terraces') { lo -= Math.abs(step.step) * unit; hi += Math.abs(step.step) * unit; }
    }
    const pad = Math.max((hi - lo) * 0.02, unit);
    return [lo - pad, hi + pad];
}

/** A short, stable fingerprint of a recipe's text: a recipe changed is a provider of its own, and the planet makes its ground again. */
function fingerprint(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(36);
}

/** Checks a recipe's form, so a wrong one says what is wrong rather than growing nothing. */
export function checkPlanetRecipe(value: unknown): string | null {
    if (!value || typeof value !== 'object') return 'a planet recipe is an object with a `shape` list';
    const recipe = value as PlanetRecipe;
    if (!Array.isArray(recipe.shape)) return 'a planet recipe needs `shape`: a list of steps (noise, ridges, craters, terraces, dunes)';
    const ops = ['noise', 'ridges', 'craters', 'terraces', 'dunes'];
    for (const [i, step] of recipe.shape.entries()) {
        if (!step || !ops.includes((step as { op: string }).op)) return `shape[${i}]: op is one of ${ops.join(', ')}`;
        if ((step.op === 'noise' || step.op === 'ridges') && !(step.scale > 0)) return `shape[${i}] (${step.op}): scale must be above 0`;
        if (step.op === 'craters' && (!(step.spacing > 0) || !Array.isArray(step.radius))) return `shape[${i}] (craters): spacing above 0 and radius [least, most]`;
        if (step.op === 'terraces' && !(step.step > 0)) return `shape[${i}] (terraces): step must be above 0`;
        if (step.op === 'dunes' && !(step.wavelength > 0)) return `shape[${i}] (dunes): wavelength must be above 0`;
    }
    for (const [i, rule] of (recipe.paint ?? []).entries()) {
        if (![1, 2, 3].includes(rule?.layer)) return `paint[${i}]: layer is 1, 2 or 3 (layer 0 is what no rule covers)`;
    }
    if (recipe.lakes !== undefined) {
        const l = recipe.lakes;
        if (!l || typeof l !== 'object' || !(l.chance >= 0 && l.chance <= 1)) return 'lakes: chance, from 0 to 1, of a crater holding one';
        if (l.fill !== undefined && !(l.fill >= 0 && l.fill <= 1)) return 'lakes.fill: from 0 (the floor) to 1 (the lowest rim)';
        if (!recipe.shape.some((step) => step?.op === 'craters')) return 'lakes: they stand in craters, and the shape has no craters step';
    }
    return null;
}

/** The provider that makes the ground `recipe` describes, named by its file and content so that an edited recipe is another provider. */
export function planetRecipeProvider(path: string, recipe: PlanetRecipe): PlanetProvider {
    const text = JSON.stringify(recipe);
    const id = `estella:recipe:${path}#${fingerprint(text)}`;
    const range = planetRecipeRange(recipe);
    let lakesKey = '', lakes: Promise<PlanetLake[]> = Promise.resolve([]);
    return {
        id,
        versions: [1],
        range: () => range,
        sample: (region) => samplePlanetRecipe(recipe, region),
        // A few craters at a time, between frames: a small world holds a thousand craters, and each lake's shore is a few hundred samples.
        lakes: (seed, _version, radius) => {
            const key = `${seed}:${radius}`;
            if (lakesKey !== key) {
                lakesKey = key;
                lakes = (async () => {
                    const found = planetRecipeCraterLakes(recipe, seed, radius), out: PlanetLake[] = [];
                    for (let i = 0; i < found.length; i += LAKES_A_SLICE) {
                        if (i) await new Promise<void>((resolve) => setTimeout(resolve, 0));
                        out.push(...planetRecipeLakesIn(recipe, seed, radius, found.slice(i, i + LAKES_A_SLICE)));
                    }
                    return out;
                })();
            }
            return lakes;
        },
        workerSource: `const recipe = ${text};\nconst evaluate = ${samplePlanetRecipe.toString()};\n`
            + `export default { id: ${JSON.stringify(id)}, versions: [1], fields: [], sample: (region) => evaluate(recipe, region) };\n`,
    };
}
