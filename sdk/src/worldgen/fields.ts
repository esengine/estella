// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    fields.ts
 * @brief   The environment a world is laid out by: numbers read anywhere in it, the same for the same seed on every machine.
 *
 * @details A field is a function of the world position. The ground's (`height`, `up`, `slope`) and the water's (`waterDepth`, and
 *          `shoreDistance`: how far a dry place is from the water's edge, negative in the water) are
 *          read from the terrain and the water; `moisture`, `temperature` and `rock` are seeded noise, slow across the world; a game
 *          adds fields of its own. A zone may set a field over its area, blended in by its weight, so a designer can make a wet hollow
 *          or a dry clearing by hand. Nothing here depends on what is loaded or in what order it was asked.
 */
import { noiseValue } from '../terrain/noise';

/** The fields at one place, by name. `height` is NaN where there is no ground. */
export type FieldValues = Record<string, number>;

/** A field of the game's own: a number at (x, z), read after the built-in ones (which it may read from `at`). */
export type FieldFn = (x: number, z: number, at: Readonly<FieldValues>) => number;

/** A seeded noise field: `scale` world units to a feature, `octaves` layers of detail. */
export interface NoiseField { scale: number; octaves?: number }

/** Where the environment comes from. */
export interface EnvironmentInputs {
    seed: number;
    /** The ground's height, how much it faces up and (if known) its normal at (x, z), or null where there is none. */
    ground(x: number, z: number): { y: number; up: number; normal?: [number, number, number] } | null;
    /** How deep water stands over the world height `y` at (x, z): above zero under water, null where there is none. */
    waterDepth?(x: number, z: number, y: number): number | null;
    /** How far (x, z) is from the water's edge across the ground: above zero on land, below in the water, null where no water is known. */
    shoreDistance?(x: number, z: number): number | null;
    /**
     * Where (x, z) is in the space the noise fields are read from. Absent, the noise is flat, over x and z; a round world gives the point's place in
     * three dimensions, so a field wanders over it with no seam where its ground's patches meet.
     */
    space?(x: number, z: number): readonly [number, number, number];
    /** The noise fields; absent ones keep their defaults (moisture 900, temperature 2400, rock 500 world units). */
    noise?: Partial<Record<string, NoiseField>>;
    /** Fields of the game's own. */
    fields?: Record<string, FieldFn>;
    /** Provider fields that only depend on the position. A game field with the same name takes precedence. */
    providerFields?: Readonly<Record<string, (x: number, z: number) => number>>;
    /** Fields set by hand over an area: the value, and how much of it holds at (x, z) (0 to 1). */
    overrides?(x: number, z: number): { field: string; value: number; weight: number }[];
}

type GroundReader = () => ReturnType<EnvironmentInputs['ground']>;

export interface PlacementRead {
    field(name: string): number | undefined;
    ground: GroundReader;
}

const DEFAULT_NOISE: Record<string, NoiseField> = {
    moisture: { scale: 900, octaves: 4 },
    temperature: { scale: 2400, octaves: 3 },
    rock: { scale: 500, octaves: 4 },
};
const GROUND_FIELDS = ['height', 'up', 'slope', 'waterDepth', 'shoreDistance'] as const;

/** A stable 32-bit hash of integers, as a number in [0, 1). */
export function hash01(...v: number[]): number {
    let h = 0x9e3779b9 | 0;
    for (const n of v) {
        h = Math.imul(h ^ (n | 0), 0x85ebca6b);
        h = (h ^ (h >>> 13)) | 0;
        h = Math.imul(h, 0xc2b2ae35);
        h = (h ^ (h >>> 16)) | 0;
    }
    return (h >>> 0) / 4294967296;
}

/** A stable hash of a string, for mixing a name into a seed. */
export function hashString(s: string): number {
    let h = 0x811c9dc5 | 0;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    return h | 0;
}

/** Fractal value noise in three dimensions, 0 to 1: what a round world's slow fields are read from, which has no seam and no pole. */
export function fbm3(x: number, y: number, z: number, seed: number, octaves: number): number {
    let sum = 0, norm = 0, amp = 1, freq = 1;
    for (let o = 0; o < octaves; o++) {
        sum += noise3(x * freq, y * freq, z * freq, seed + o * 131) * amp;
        norm += amp;
        amp *= 0.5;
        freq *= 2;
    }
    return sum / norm;
}

function hash3(x: number, y: number, z: number, seed: number): number {
    return hash01(x, y, z, seed);
}

/** Smooth value noise in three dimensions, 0 to 1, at a point measured in lattice cells. */
function noise3(x: number, y: number, z: number, seed: number): number {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
    const c = (dx: number, dy: number, dz: number): number => hash3(ix + dx, iy + dy, iz + dz, seed);
    const x00 = c(0, 0, 0) + (c(1, 0, 0) - c(0, 0, 0)) * sx, x10 = c(0, 1, 0) + (c(1, 1, 0) - c(0, 1, 0)) * sx;
    const x01 = c(0, 0, 1) + (c(1, 0, 1) - c(0, 0, 1)) * sx, x11 = c(0, 1, 1) + (c(1, 1, 1) - c(0, 1, 1)) * sx;
    const y0 = x00 + (x10 - x00) * sy, y1 = x01 + (x11 - x01) * sy;
    return y0 + (y1 - y0) * sz;
}

/** Fractal value noise, 0 to 1. */
export function fbm(x: number, z: number, seed: number, octaves: number): number {
    let sum = 0, norm = 0, amp = 1, freq = 1;
    for (let o = 0; o < octaves; o++) {
        sum += noiseValue(x * freq, z * freq, seed + o * 131) * amp;
        norm += amp;
        amp *= 0.5;
        freq *= 2;
    }
    return sum / norm;
}

/** Samples the environment. */
export class Environment {
    private readonly noise_: Record<string, NoiseField>;
    private readonly seeds_: Record<string, number> = {};

    constructor(readonly inputs: EnvironmentInputs) {
        this.noise_ = { ...DEFAULT_NOISE };
        for (const [name, f] of Object.entries(inputs.noise ?? {})) if (f) this.noise_[name] = f;
        for (const name of Object.keys(this.noise_)) this.seeds_[name] = (inputs.seed * 7919) ^ hashString(name);
    }

    /** Reads the fields a biome asks for without defining a property for every field at each position. */
    fieldReader(x: number, z: number): (name: string) => number | undefined {
        return this.fieldReaderAt(x, z);
    }

    /** @internal The placement's fields and normal can use the same terrain sample. */
    placementRead(x: number, z: number): PlacementRead {
        const ground = this.groundReader(x, z);
        return { field: this.fieldReaderAt(x, z, ground), ground };
    }

    private fieldReaderAt(x: number, z: number, ground?: GroundReader): (name: string) => number | undefined {
        const overrides = this.inputs.overrides?.(x, z);
        // Custom fields can inspect the whole sample. Overrides can evaluate a field before later overrides change its dependencies.
        if (overrides?.length || Object.keys(this.inputs.fields ?? {}).length) {
            const at = this.sampleAt(x, z, overrides, ground);
            return (name) => at[name];
        }
        const read = this.baseReader(x, z, ground);
        const values: Record<string, number | undefined> = Object.create(null);
        return (name) => name in values ? values[name] : (values[name] = read(name));
    }

    private groundReader(x: number, z: number): GroundReader {
        let g: ReturnType<EnvironmentInputs['ground']> | undefined;
        return () => g === undefined ? (g = this.inputs.ground(x, z)) : g;
    }

    private baseReader(x: number, z: number, ground = this.groundReader(x, z)): (name: string) => number | undefined {
        return (name) => {
            const provider = this.inputs.providerFields;
            if (provider && Object.prototype.hasOwnProperty.call(provider, name)) return provider[name]!(x, z);
            if (Object.prototype.hasOwnProperty.call(this.noise_, name)) {
                const f = this.noise_[name]!;
                const scale = Math.max(f.scale, 1e-6), octaves = Math.max(1, f.octaves ?? 3);
                const p = this.inputs.space?.(x, z);
                return p ? fbm3(p[0] / scale, p[1] / scale, p[2] / scale, this.seeds_[name]!, octaves)
                    : fbm(x / scale, z / scale, this.seeds_[name]!, octaves);
            }
            switch (name) {
                case 'height': return ground()?.y ?? NaN;
                case 'up': return ground()?.up ?? 1;
                case 'slope': return 1 - (ground()?.up ?? 1);
                case 'waterDepth': {
                    const gr = ground();
                    return gr && this.inputs.waterDepth ? this.inputs.waterDepth(x, z, gr.y) ?? -Infinity : -Infinity;
                }
                case 'shoreDistance': return this.inputs.shoreDistance?.(x, z) ?? Infinity;
                default: return undefined;
            }
        };
    }

    /**
     * Every field at (x, z), each worked out the first time it is read and not before: a biome reads three or four of the dozen, and a candidate asks
     * of every biome, so working all of them out for each was most of what laying out a world cost.
     */
    sample(x: number, z: number): FieldValues {
        return this.sampleAt(x, z, this.inputs.overrides?.(x, z));
    }

    private sampleAt(x: number, z: number, overrides: ReturnType<NonNullable<EnvironmentInputs['overrides']>> | undefined,
                     ground?: GroundReader): FieldValues {
        const at: FieldValues = {};
        const lazy = (name: string, compute: () => number): void => {
            let done = false, value = 0;
            Object.defineProperty(at, name, {
                enumerable: true, configurable: true,
                get: () => {
                    if (!done) {
                        value = compute();
                        done = true;
                    }
                    return value;
                },
                set: (v: number) => { value = v; done = true; },
            });
        };
        const read = this.baseReader(x, z, ground);
        for (const name of GROUND_FIELDS) lazy(name, () => read(name)!);
        for (const name of Object.keys(this.noise_)) lazy(name, () => read(name)!);
        for (const name of Object.keys(this.inputs.providerFields ?? {})) lazy(name, () => read(name)!);
        for (const [name, f] of Object.entries(this.inputs.fields ?? {})) lazy(name, () => f(x, z, at));
        for (const o of overrides ?? []) {
            const base = at[o.field] ?? o.value;
            at[o.field] = base + (o.value - base) * Math.min(Math.max(o.weight, 0), 1);
        }
        return at;
    }
}
