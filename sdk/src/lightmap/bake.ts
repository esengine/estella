// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    bake.ts
 * @brief   The lightmap bake: lay out, rasterise, solve direct, bounce, dilate, encode.
 */

import { MeshChannel, MeshChannelType, type MeshData, type MeshChannelDesc } from '../asset/meshFormat';
import { Bvh, type TriangleSoup } from './bvh';
import {
    layoutAtlas, rasterizeLumels, atlasDemand, SPARSE_LIGHTMAP_UV, type BakeSurface, type SurfacePatch,
} from './atlas';
import { solveDirect, solveGather, type BakeLight, type HitLookup } from './solve';
import { skyRadiance, type SkySpec } from './sky';
import type { LumelField } from './atlas';
import { packBeside } from './pack';
import { planProbes, gatherBricks, stitchBricks, solveProbesAt, type ProbeGrid } from './probes';
import { captureReflection, flatSky, type CapturedPanorama, type SkyRadiance }
    from './reflection';

export interface BakeOptions {
    /** Side of the square atlas, in texels. */
    atlasSize?: number;
    /** Texels per world unit. A unit is a design pixel, so a metre-based density
     *  would ask for an atlas no scene could fit. */
    texelsPerUnit?: number;
    /** How many times light may reflect; zero is direct light only. */
    bounces?: number;
    /** Rays each lumel gathers per bounce. */
    samples?: number;
    /** Uniform sky radiance where no {@link sky} is given; still occluded. */
    ambient?: readonly [number, number, number];
    /** What a ray escaping the scene receives, as the frame lights by it. Data, so
     *  a bake split across threads can carry it. */
    sky?: SkySpec | SkyRadiance;
    /** Texels solved edges are smeared outwards, so bilinear taps near a chart
     *  border do not read empty atlas. */
    dilate?: number;
    /** Probe grids solved in the same light field, after the surfaces. */
    probeGrids?: readonly ProbeGrid[];
    /** Bake probes without the sky, plus how much sky each sees, so the frame can
     *  light them with its live sky. Off, probes hold the sky as baked. */
    skyOcclusion?: boolean;
    /** Geometry with no lightmap UV set: it shadows surfaces and hides sky from
     *  probes, and a ray that meets it finds it unlit. */
    occluders?: readonly BakeSurface[];
    /** Directions each probe gathers, over the whole sphere. */
    probeSamples?: number;
    /** Brick sizes a grid may use where {@link ProbeGrid.levels} is unset: 1 solves
     *  every probe; more spaces probes away from geometry at 2, 4... times the spacing. */
    probeLevels?: number;
    /** Reflection capture positions, one panorama each, in the same light field. */
    reflectionProbes?: readonly (readonly [number, number, number])[];
    /** Width of a captured panorama; its height is half. Small because the
     *  prefilter blurs it anyway. */
    reflectionWidth?: number;
    /** What a captured ray escaping the scene brings back; the flat ambient when unset. */
    reflectionSky?: SkyRadiance;
}

export interface BakeResult {
    /** `atlasSize * atlasSize * 4` bytes; see {@link encodeLightmap}. */
    pixels: Uint8Array;
    size: number;
    /** Each surface's `MeshLightmap.scaleOffset`, in order. */
    scaleOffset: Array<[number, number, number, number]>;
    /** Per surface: the lights whose brightness its draw still follows, or null where it has none. */
    lamps: Array<BakedLamps | null>;
    /** What did not go as the scene asked, one sentence each. */
    notes: string[];
    /** Texels the surfaces cover. */
    lumels: number;
    /** Per surface: the share of its texels its own lightmap UVs laid twice. */
    shared: Float32Array;
    /** Nine RGB coefficients per probe, one array per grid: x fastest for a dense
     *  grid (as a version 2 `.esprobes` carries), brick after brick for a sparse one. */
    probes: Float32Array[];
    /** Per grid: null when dense, else four ints per brick (first finest-brick cell
     *  x, y, z and span in those cells), whose BRICK_PROBES probes `probes` holds in turn. */
    probeBricks: (Int32Array | null)[];
    /** With {@link BakeOptions.skyOcclusion}: nine sky-visibility coefficients per
     *  probe, laid out as `probes`. Empty without it. */
    probeSkyVisibility: Float32Array[];
    /** One captured sphere per {@link BakeOptions.reflectionProbes}, in order, for
     *  the caller to prefilter into an atlas column. */
    reflections: CapturedPanorama[];
}

/** The most stationary lights one surface keeps apart; past them the weakest are held at the brightness they were baked at. */
export const MAX_SURFACE_LAMPS = 6;

/**
 * The stationary lights of one surface. Each has a channel of a patch beside the surface's own (three lights a patch): the share of
 * the light that arrives, shadowed, over the most that does, as a square root. What a `MeshLightmap` carries.
 */
export interface BakedLamps {
    /** {@link BakeLight.source} of each, strongest first. */
    sources: number[];
    /** Where the patches are, as an offset in UV from the surface's own: `[u, v]` for lights 0-2, then for 3-5. */
    patches: [number, number, number, number];
    /** The most of each light that arrives anywhere on the surface, per unit of its colour and brightness. */
    peaks: number[];
}

/** The `MeshLightmap` fields a bake writes beside the atlas itself, the same from the command line and the editor. */
export function meshLightmapFields(rect: readonly [number, number, number, number], lamps: BakedLamps | null | undefined): {
    scaleOffset: { x: number; y: number; z: number; w: number };
    lamps?: number[]; lampPatches?: { x: number; y: number; z: number; w: number }; lampPeaks?: number[];
} {
    const vec = (v: readonly [number, number, number, number]) => ({ x: v[0], y: v[1], z: v[2], w: v[3] });
    return { scaleOffset: vec(rect), ...(lamps ? { lamps: [...lamps.sources], lampPatches: vec(lamps.patches), lampPeaks: [...lamps.peaks] } : {}) };
}

/** Bake defaults, shared with `BakedLighting` so the two cannot drift apart. */
export const BAKE_DEFAULTS = {
    atlasSize: 1024,
    texelsPerUnit: 0.25,
    // Light walls keep most light per bounce, so few bounces under-light a room. Eight is within ~10% of
    // Cycles' twelve in tools/render-lab gi_room; 2 to 8 took a 252k-lumel bake from 1.7 s to 2.4 s.
    bounces: 8,
    samples: 64,
    ambient: [0, 0, 0] as readonly [number, number, number],
    dilate: 2,
    probeGrids: [] as readonly ProbeGrid[],
    probeSamples: 128,
    probeLevels: 1,
    skyOcclusion: false,
    reflectionProbes: [] as readonly (readonly [number, number, number])[],
    reflectionWidth: 64,
};

const chan = (m: MeshData, s: number): MeshChannelDesc | undefined =>
    m.channels.find((c) => c.semantic === s);

/** Every surface's triangles in world space plus hit data. Occluders come last,
 *  with no atlas place: a ray that meets one finds it unlit. */
function collect(lit: readonly BakeSurface[], litPatches: readonly SurfacePatch[],
                 texelsPerUnit: number,
                 occluders: readonly BakeSurface[] = []): { soup: TriangleSoup; lookup: HitLookup } {
    const surfaces = occluders.length ? [...lit, ...occluders] : lit;
    const patches: readonly SurfacePatch[] = occluders.length
        ? [...litPatches, ...occluders.map((): SurfacePatch => ({ side: 0, x: -1, y: -1, rotated: false, scaleOffset: [0, 0, 0, 0] }))]
        : litPatches;
    let total = 0;
    for (const s of surfaces) total += Math.floor(s.mesh.indices.length / 3);
    const positions = new Float32Array(total * 9);
    const triUV = new Float32Array(total * 6);
    const triSurface = new Int32Array(total);
    const patch = new Float32Array(surfaces.length * 4);
    const albedo = new Float32Array(surfaces.length * 3);
    const triNormal = new Float32Array(total * 3);
    const twoSided = new Uint8Array(surfaces.length);
    const coverage = new Float32Array(surfaces.length);

    let at = 0;
    for (let s = 0; s < surfaces.length; s++) {
        const mesh = surfaces[s].mesh;
        const m = surfaces[s].transform;
        const a = surfaces[s].albedo ?? [0.5, 0.5, 0.5];
        albedo.set(a, s * 3);
        twoSided[s] = surfaces[s].twoSided ? 1 : 0;
        coverage[s] = Math.min(1, Math.max(0, surfaces[s].coverage ?? 1));
        patch[s * 4] = patches[s].x;
        patch[s * 4 + 1] = patches[s].y;
        patch[s * 4 + 2] = patches[s].side;
        patch[s * 4 + 3] = patches[s].rotated ? 1 : 0;

        const pos = chan(mesh, MeshChannel.Position);
        const uv1 = chan(mesh, MeshChannel.TexCoord1);
        const nrm = chan(mesh, MeshChannel.Normal);
        const view = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset, mesh.vertices.byteLength);
        const idx = mesh.indices;
        for (let i = 0; i + 2 < idx.length; i += 3, at++) {
            triSurface[at] = s;
            for (let k = 0; k < 3; k++) {
                const v = idx[i + k];
                if (pos && pos.type === MeshChannelType.Float32) {
                    const b = v * mesh.vertexStride + pos.offset;
                    const x = view.getFloat32(b, true);
                    const y = view.getFloat32(b + 4, true);
                    const z = pos.components >= 3 ? view.getFloat32(b + 8, true) : 0;
                    positions[at * 9 + k * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
                    positions[at * 9 + k * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
                    positions[at * 9 + k * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
                }
                if (uv1 && uv1.type === MeshChannelType.Float32) {
                    const b = v * mesh.vertexStride + uv1.offset;
                    triUV[at * 6 + k * 2] = view.getFloat32(b, true);
                    triUV[at * 6 + k * 2 + 1] = view.getFloat32(b + 4, true);
                }
                if (nrm && nrm.type === MeshChannelType.Float32) {
                    const b = v * mesh.vertexStride + nrm.offset;
                    const x = view.getFloat32(b, true);
                    const y = view.getFloat32(b + 4, true);
                    const z = view.getFloat32(b + 8, true);
                    // Upper 3x3, not the inverse transpose: only the sign is read.
                    triNormal[at * 3] += m[0] * x + m[4] * y + m[8] * z;
                    triNormal[at * 3 + 1] += m[1] * x + m[5] * y + m[9] * z;
                    triNormal[at * 3 + 2] += m[2] * x + m[6] * y + m[10] * z;
                }
            }
        }
    }
    // No declared normal: use the winding's, since a zero vector calls every arrival a back.
    for (let t = 0; t < total; t++) {
        const at = t * 3;
        if (triNormal[at] !== 0 || triNormal[at + 1] !== 0 || triNormal[at + 2] !== 0) continue;
        const p = t * 9;
        const e1 = [positions[p + 3] - positions[p], positions[p + 4] - positions[p + 1],
                    positions[p + 5] - positions[p + 2]];
        const e2 = [positions[p + 6] - positions[p], positions[p + 7] - positions[p + 1],
                    positions[p + 8] - positions[p + 2]];
        triNormal[at] = e1[1] * e2[2] - e1[2] * e2[1];
        triNormal[at + 1] = e1[2] * e2[0] - e1[0] * e2[2];
        triNormal[at + 2] = e1[0] * e2[1] - e1[1] * e2[0];
    }
    return { soup: { positions, count: total },
             lookup: { triUV, triSurface, patch, albedo, triNormal, twoSided, coverage,
                       cutouts: coverage.some((c) => c < 1),
                       backReach: texelsPerUnit > 0 ? 0.5 / texelsPerUnit : 0 } };
}

/** Marks the texels of a square as one patch's. */
function own(owner: Int32Array, size: number, x: number, y: number, side: number, patch: number): void {
    for (let row = Math.max(y, 0); row < Math.min(y + side, size); row++) {
        owner.fill(patch, row * size + Math.max(x, 0), row * size + Math.min(x + side, size));
    }
}

/** Whose each texel is, a patch's ring of one past it included where no other patch stands; -1 for nobody's. */
function patchOwners(patches: readonly SurfacePatch[], size: number): Int32Array {
    const owner = new Int32Array(size * size).fill(-1);
    patches.forEach((p, i) => own(owner, size, p.x - 1, p.y - 1, p.side + 2, i));
    patches.forEach((p, i) => own(owner, size, p.x, p.y, p.side, i));
    return owner;
}

/** Smears solved texels outwards so a bilinear tap near a chart edge reads light, not the gap. */
function dilate(radiance: Float32Array, solved: Uint8Array, owner: Int32Array, size: number, rounds: number): void {
    for (let round = 0; round < rounds; round++) {
        const filled = solved.slice();
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const at = y * size + x;
                if (solved[at] || owner[at]! < 0) continue;
                let r = 0, g = 0, b = 0, n = 0;
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const nx = x + dx, ny = y + dy;
                        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
                        const near = ny * size + nx;
                        if (!solved[near] || owner[near] !== owner[at]) continue;
                        r += radiance[near * 3]; g += radiance[near * 3 + 1]; b += radiance[near * 3 + 2];
                        n++;
                    }
                }
                if (n === 0) continue;
                radiance[at * 3] = r / n; radiance[at * 3 + 1] = g / n; radiance[at * 3 + 2] = b / n;
                filled[at] = 1;
            }
        }
        solved.set(filled);
    }
}

/**
 * The most an atlas texel holds, in units of a flat ambient of one. Stored as the
 * square root of its fraction, alpha opaque: eight plain bits stop at one, and a
 * scale in alpha does not survive a premultiplying decoder. `bakedIrradiance` reads it.
 */
export const LIGHTMAP_RANGE = 8;

/** Irradiance to atlas bytes: `sqrt(v / LIGHTMAP_RANGE)` per channel, alpha 255. */
export function encodeLightmap(rgb: Float32Array, count: number): Uint8Array {
    const out = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
        for (let k = 0; k < 3; k++) {
            const v = Math.min(1, Math.max(0, rgb[i * 3 + k] / LIGHTMAP_RANGE));
            out[i * 4 + k] = Math.round(Math.sqrt(v) * 255);
        }
        out[i * 4 + 3] = 255;
    }
    return out;
}

/**
 * The atlas as an image file holds it: texel row `y` in image row `size - 1 - y`.
 * The engine uploads bottom-up, so UV 0 reads the image's last row.
 */
export function lightmapImage(pixels: Uint8Array, size: number): Uint8Array {
    const out = new Uint8Array(pixels.length);
    const row = size * 4;
    for (let y = 0; y < size; y++) out.set(pixels.subarray(y * row, (y + 1) * row), (size - 1 - y) * row);
    return out;
}

/** What {@link encodeLightmap} wrote at texel `i`. */
export function decodeLightmap(pixels: ArrayLike<number>, i: number): [number, number, number] {
    const d = (b: number): number => (b / 255) * (b / 255) * LIGHTMAP_RANGE;
    return [d(pixels[i * 4]), d(pixels[i * 4 + 1]), d(pixels[i * 4 + 2])];
}

/** Why the surfaces do not fit, naming the largest; sparse lightmap UVs need an unwrap, not a bigger atlas. */
function refusal(surfaces: readonly BakeSurface[], size: number, texelsPerUnit: number): string {
    const demand = atlasDemand(surfaces, size, texelsPerUnit)
        .map((d, i) => ({ ...d, name: surfaces[i]?.label ?? `surface ${i}` }))
        .sort((a, b) => b.side - a.side)
        .slice(0, 3);
    const named = demand.map((d) => `${d.name} (${d.side}x${d.side}, its lightmap UVs cover`
        + ` ${(d.uvCoverage * 100).toFixed(1)}%)`).join(', ');
    const sparse = demand.some((d) => d.uvCoverage < SPARSE_LIGHTMAP_UV)
        ? '; one whose lightmap UVs cover little of their square wastes the rest, which'
          + ' Generate Lightmap UVs on its model unwraps away'
        : '';
    return `bakeLightmap: ${surfaces.length} surface(s) do not fit a ${size}px atlas at`
        + ` ${texelsPerUnit} texels per unit — raise the atlas or lower the density.`
        + ` The largest: ${named}${sparse}`;
}

/** Everything a solve step reads, as arrays another thread can be handed. */
export interface BakeScene {
    lumels: LumelField;
    tris: TriangleSoup;
    lookup: HitLookup;
    lights: readonly BakeLight[];
    sky: SkySpec | SkyRadiance;
    atlasSize: number;
    samples: number;
}

/** One pass over every lumel or a list of probes. Each item writes only its own
 *  entries of `out`, so any split of the range gives the same result. */
export type BakeJob =
    /** `lights`, where given, instead of the scene's: the static lights alone, whose direct light lit surfaces keep. */
    | { kind: 'direct'; out: Float32Array; lights?: readonly BakeLight[] }
    | { kind: 'gather'; atlas: Float32Array; out: Float32Array }
    /** Probes at `positions` gather `atlas` into 27 coefficients each; with sky
     *  occlusion the sky is not gathered and nine visibility coefficients go to `skyVisibility`. */
    | { kind: 'probes'; atlas: Float32Array; positions: Float64Array; samples: number;
        out: Float32Array; skyVisibility: Float32Array | null };

export interface BakeStep {
    scene: BakeScene;
    job: BakeJob;
}

/** The item count a job runs over; a driver splits [0, jobLength) however it likes. */
export function jobLength(step: BakeStep): number {
    return step.job.kind === 'probes' ? step.job.positions.length / 3 : step.scene.lumels.count;
}

/** Runs jobs against one scene over any range of its lumels (or a probe job's probes); one per thread. */
export function bakeRunner(scene: BakeScene): (job: BakeJob, from: number, to: number) => void {
    const bvh = new Bvh(scene.tris);
    const sky = typeof scene.sky === 'function' ? scene.sky : skyRadiance(scene.sky);
    return (job, from, to) => {
        if (job.kind === 'direct') solveDirect(scene.lumels, bvh, scene.lookup, job.lights ?? scene.lights, job.out, from, to);
        else if (job.kind === 'gather') {
            solveGather(scene.lumels, bvh, scene.lookup, job.atlas, scene.atlasSize, scene.samples, sky, job.out, from, to);
        } else {
            solveProbesAt(job.positions, from, to, bvh, scene.lookup, job.atlas, scene.atlasSize, job.samples, sky,
                          job.out, job.skyVisibility);
        }
    };
}

/** A stationary light reaching less than this anywhere on a surface, at the brightness it was baked at, is not on it. */
const LAMP_FLOOR = 1 / 1024;

/**
 * The stationary lights of every lit surface: each solved alone as a share of itself, the strongest of a surface given channels in free
 * space of the atlas and the rest added to its own patch as they shine. `write` puts both into the atlas before it is dilated.
 */
function* solveStationary(scene: BakeScene, surfaces: readonly BakeSurface[], patches: readonly SurfacePatch[]): Generator<BakeStep,
    { lamps: Array<BakedLamps | null>; notes: string[]; owner: Int32Array; write: (stored: Float32Array, solved: Uint8Array) => void }, void> {
    const { lumels, atlasSize: size } = scene;
    const lamps: Array<BakedLamps | null> = surfaces.map(() => null);
    const notes: string[] = [];
    const owner = patchOwners(patches, size);
    const lights = scene.lights.filter((l) => l.mobility === 'stationary');
    if (lights.length === 0 || !surfaces.some((s) => s.realtimeDirect === true)) return { lamps, notes, owner, write: () => {} };

    // A surface's lumels are one run of the field.
    const from = new Int32Array(surfaces.length).fill(-1), to = new Int32Array(surfaces.length);
    for (let i = 0; i < lumels.count; i++) {
        const s = lumels.surface[i]!;
        if (from[s] < 0) from[s] = i;
        to[s] = i + 1;
    }
    interface Arrival { light: BakeLight; share: Float32Array; peak: number; strength: number }
    const arriving: Arrival[][] = surfaces.map(() => []);
    const out = new Float32Array(lumels.count * 3);
    for (const light of lights) {
        out.fill(0);
        yield { scene, job: { kind: 'direct', out, lights: [{ ...light, color: [1, 1, 1], intensity: 1 }] } };
        const brightness = Math.max(light.color[0], light.color[1], light.color[2]) * light.intensity;
        for (let s = 0; s < surfaces.length; s++) {
            if (surfaces[s]!.realtimeDirect !== true || from[s] < 0) continue;
            let peak = 0, sum = 0;
            for (let i = from[s]; i < to[s]; i++) { const v = out[i * 3]!; sum += v; if (v > peak) peak = v; }
            if (peak * brightness < LAMP_FLOOR) continue;
            const share = new Float32Array(to[s] - from[s]);
            for (let i = 0; i < share.length; i++) share[i] = out[(from[s] + i) * 3]!;
            arriving[s]!.push({ light, share, peak, strength: sum * brightness });
        }
    }

    const wanted: { surface: number; page: number }[] = [];
    arriving.forEach((list, surface) => {
        list.sort((a, b) => b.strength - a.strength);
        if (list.length > MAX_SURFACE_LAMPS) {
            notes.push(`${surfaces[surface]!.label ?? `surface ${surface}`}: ${list.length} Stationary lights reach it and a surface follows`
                + ` ${MAX_SURFACE_LAMPS}; the weakest ${list.length - MAX_SURFACE_LAMPS} stay at the brightness they were baked at. Split the mesh so`
                + ' each part has fewer');
        }
        for (let page = 0; page * 3 < Math.min(list.length, MAX_SURFACE_LAMPS); page++) wanted.push({ surface, page });
    });
    // A texel apart on every side: a filtered read at a patch's edge takes half of the texel past it.
    const places = packBeside(size, patches.map((p) => ({ x: p.x - 1, y: p.y - 1, width: p.side + 2, height: p.side + 2 })),
                              wanted.map((w) => patches[w.surface]!.side + 2));
    const pages: ({ x: number; y: number } | null)[][] = surfaces.map(() => []);
    wanted.forEach((w, i) => {
        const at = places[i];
        if (at) own(owner, size, at.x, at.y, patches[w.surface]!.side + 2, patches.length + i);
        pages[w.surface]![w.page] = at ? { x: at.x + 1, y: at.y + 1 } : null;
    });

    const held: number[] = arriving.map((list, s) => {
        const placed = pages[s]!.findIndex((p) => !p);
        return Math.min(list.length, MAX_SURFACE_LAMPS, (placed < 0 ? pages[s]!.length : placed) * 3);
    });
    const crowded = arriving.filter((list, s) => held[s]! < Math.min(list.length, MAX_SURFACE_LAMPS)).length;
    if (crowded > 0) {
        notes.push(`${crowded} surface(s) found no room in the ${size}px atlas for their Stationary lights, which stay at the brightness`
            + ' they were baked at there; raise BakedLighting atlasSize');
    }
    arriving.forEach((list, s) => {
        const count = held[s]!;
        if (count === 0) return;
        const own = patches[s]!;
        const at = (page: number): [number, number] => {
            const p = page * 3 < count ? pages[s]![page]! : own;
            return [(p.x - own.x) / size, (p.y - own.y) / size];
        };
        lamps[s] = { sources: list.slice(0, count).map((a) => a.light.source ?? -1), patches: [...at(0), ...at(1)],
                     peaks: list.slice(0, count).map((a) => Number(a.peak.toPrecision(6))) };
    });

    const write = (stored: Float32Array, solved: Uint8Array): void => {
        arriving.forEach((list, s) => list.forEach((lamp, n) => {
            const live = n < held[s]!, page = live ? pages[s]![Math.floor(n / 3)]! : null, own = patches[s]!;
            const shift = page ? (page.y - own.y) * size + (page.x - own.x) : 0;
            for (let i = 0; i < lamp.share.length; i++) {
                const texel = lumels.texel[from[s]! + i]!, v = lamp.share[i]!;
                if (page) {
                    stored[(texel + shift) * 3 + n % 3] = v / lamp.peak * LIGHTMAP_RANGE;
                    solved[texel + shift] = 1;
                } else for (let k = 0; k < 3; k++) stored[texel * 3 + k] += v * lamp.light.color[k]! * lamp.light.intensity;
            }
        }));
    };
    return { lamps, notes, owner, write };
}

/**
 * A bake as its passes: the driver runs each yielded job fully before asking for
 * the next. Throws when the surfaces do not fit rather than shrinking one to a
 * resolution different from its neighbours.
 */
export function* bakeLightmapSteps(surfaces: readonly BakeSurface[], lights: readonly BakeLight[],
                                   options: BakeOptions = {}): Generator<BakeStep, BakeResult, void> {
    const opts = { ...BAKE_DEFAULTS, ...options };
    const size = opts.atlasSize;
    const patches = layoutAtlas(surfaces, size, opts.texelsPerUnit);
    if (!patches) throw new Error(refusal(surfaces, size, opts.texelsPerUnit));
    const lumels = rasterizeLumels(surfaces, patches, size);
    const { soup, lookup } = collect(surfaces, patches, opts.texelsPerUnit, options.occluders ?? []);
    const skyOf = options.sky ?? { kind: 'flat', rgb: opts.ambient };
    const scene: BakeScene = { lumels, tris: soup, lookup, lights, sky: skyOf,
                               atlasSize: size, samples: opts.samples };

    const direct = new Float32Array(lumels.count * 3);
    yield { scene, job: { kind: 'direct', out: direct } };
    // A lit surface's draw adds the lamps itself, except the static ones: their direct light is what its patch keeps
    // (the frame leaves a light with Light.bakedDirect out of a surface that draws a lightmap).
    const staticLights = lights.filter((l) => l.mobility === 'static');
    let staticDirect: Float32Array | null = null;
    if (staticLights.length > 0 && surfaces.some((s) => s.realtimeDirect === true)) {
        if (staticLights.length === lights.length) staticDirect = direct;
        else {
            staticDirect = new Float32Array(lumels.count * 3);
            yield { scene, job: { kind: 'direct', out: staticDirect, lights: staticLights } };
        }
    }

    const stationary = yield* solveStationary(scene, surfaces, patches);

    // Pass n gathers what texels gave off after pass n-1. With no bounce the
    // single pass is the sky alone, still shadowed.
    const outgoing = new Float32Array(size * size * 3);
    const indirect = new Float32Array(lumels.count * 3);
    for (let pass = 0; pass < Math.max(1, opts.bounces); pass++) {
        if (opts.bounces > 0) {
            for (let i = 0; i < lumels.count; i++) {
                const at = lumels.texel[i] * 3;
                for (let k = 0; k < 3; k++) outgoing[at + k] = direct[i * 3 + k] + indirect[i * 3 + k];
            }
        }
        yield { scene, job: { kind: 'gather', atlas: outgoing, out: indirect } };
    }

    // `radiance` is what probes and captures read; `stored` is what the atlas keeps: where the draw adds lamps itself, the
    // direct light of the static lights alone.
    const radiance = new Float32Array(size * size * 3);
    const stored = new Float32Array(size * size * 3);
    const solved = new Uint8Array(size * size);
    for (let i = 0; i < lumels.count; i++) {
        const at = lumels.texel[i] * 3;
        const lampsLive = surfaces[lumels.surface[i]]?.realtimeDirect === true;
        for (let k = 0; k < 3; k++) {
            radiance[at + k] = direct[i * 3 + k] + indirect[i * 3 + k];
            stored[at + k] = (lampsLive ? (staticDirect ? staticDirect[i * 3 + k] : 0) : direct[i * 3 + k]) + indirect[i * 3 + k];
        }
        solved[lumels.texel[i]] = 1;
    }
    const solvedStored = solved.slice();
    stationary.write(stored, solvedStored);
    // The patches of the stationary lights are no light of their own: nothing gathers or probes them.
    dilate(radiance, solved, stationary.owner, size, opts.dilate);
    dilate(stored, solvedStored, stationary.owner, size, opts.dilate);
    const pixels = encodeLightmap(stored, size * size);

    // Probes read the full-precision atlas after all bounces. Bricks are fine
    // where geometry is.
    let built: Bvh | null = null;
    const bvh = (): Bvh => (built ??= new Bvh(soup));
    const probeSkyVisibility: Float32Array[] = [];
    const probes: Float32Array[] = [];
    const probeBricks: (Int32Array | null)[] = [];
    for (const grid of opts.probeGrids) {
        const layout = planProbes({ ...grid, levels: grid.levels ?? opts.probeLevels },
                                  (lo, hi) => bvh().overlaps(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]));
        const count = layout.positions.length / 3;
        const out = new Float32Array(count * 27);
        const visibility = opts.skyOcclusion ? new Float32Array(count * 9) : null;
        yield { scene, job: { kind: 'probes', atlas: radiance, positions: layout.positions, samples: opts.probeSamples,
                              out, skyVisibility: visibility } };
        const irradiance = gatherBricks(layout, out, 27);
        const sky = visibility ? gatherBricks(layout, visibility, 9) : null;
        // A fine brick's face takes the coarse neighbour's light so reads across it do not jump.
        if (layout.bricks) {
            stitchBricks(layout.resolution, layout.bricks, irradiance, 27);
            if (sky) stitchBricks(layout.resolution, layout.bricks, sky, 9);
        }
        probes.push(irradiance);
        probeBricks.push(layout.bricks ?? null);
        if (sky) probeSkyVisibility.push(sky);
    }

    // Same field as the probes, so a wall's reflection matches the light it casts.
    const width = Math.max(8, opts.reflectionWidth);
    const captured = options.reflectionSky ?? flatSky(opts.ambient);
    const reflections = opts.reflectionProbes.map((at) =>
        captureReflection(at, bvh(), lookup, radiance, size, width, Math.max(4, width >> 1), captured));

    return {
        pixels,
        size,
        scaleOffset: patches.map((p) => p.scaleOffset),
        lamps: stationary.lamps,
        notes: stationary.notes,
        lumels: lumels.count,
        shared: lumels.shared,
        probes,
        probeBricks,
        probeSkyVisibility,
        reflections,
    };
}

/** {@link bakeLightmapSteps} driven on this thread. */
export function bakeLightmap(surfaces: readonly BakeSurface[], lights: readonly BakeLight[],
                             options: BakeOptions = {}): BakeResult {
    const steps = bakeLightmapSteps(surfaces, lights, options);
    let runner: ReturnType<typeof bakeRunner> | null = null;
    for (;;) {
        const next = steps.next();
        if (next.done) return next.value;
        runner ??= bakeRunner(next.value.scene);
        runner(next.value.job, 0, jobLength(next.value));
    }
}
