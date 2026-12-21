// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    lightmapBake.ts
 * @brief   A scene's surfaces and lights become the atlas a `MeshLightmap` reads.
 *
 * The computation lives here and the caller only writes files; surfaces arrive
 * already placed by the editor.
 */
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { bakeLightmapSteps, bakeRunner, lightmapImage, decodeMesh, builtinMeshTemplate, MeshChannel,
         type MeshData, type BakeSurface, type BakeLight, type BakeOptions, type BakedLamps,
         type BakeStep, type CapturedPanorama, type ProbeGrid, encodeProbeFile, PROBE_FILE_VERSION,
         PROBE_FILE_SPARSE_VERSION, jobLength,
         type ProbeVolumeDocument } from 'esengine';
import { encodeRgbaPng } from './png';
import { adoptOrphan } from './assetMeta';
import { META_EXT } from './contentPolicy';
import { surfaceTextureReader, type BakeSurfaceTexture } from './lightmapMaterials';

export { BakeKernelExecutor } from './lightmapKernel';
export { bakeTextureFingerprint } from './lightmapMaterials';
import { bakeSceneReflections, bakeSky, irradianceSky, type BakeEnvironment,
         type ReflectionBakeResult } from './reflectionBake';

// Re-exported so the CLI reaches them through one module. A second composeTRS
// would put the CLI and editor bakes a rounding error apart.
export { bakeHoldsStill, bakeKeepsDirect, meshLightmapFields, bakePlacements, bakeReceiverOf, bakeFingerprint, bakeLightOf, bakeLightProblem, bakeLightProblemText, composeTRS,
         BAKE_DEFAULTS, sceneAmbientLights, sceneEnvironment,
         type BakeMobility, type BakeReceiver, type BakeInputs } from 'esengine';

/** One placed object, as the editor's world describes it. */
export interface SceneBakeSurface {
    /** Absolute path of the `.esmesh` this object draws, or '' when
     *  {@link builtinRef} names the geometry instead. */
    meshFile: string;
    /** `builtin:<id>` for stock geometry, which is built from code. */
    builtinRef?: string;
    label: string;
    /** Column-major 4x4 world transform. */
    transform: number[];
    /** For an imported model, the material's `baseColorFactor`. */
    baseColor?: [number, number, number];
    /** Absolute path of the base colour texture; its average times the factor
     *  is the albedo, since either may carry the colour. */
    baseColorTexture?: string;
    /** False where the simulation moves this object (see `bakeHoldsStill`): it
     *  is lit by probe volumes instead of an atlas patch. Absent = true. */
    holdsStill?: boolean;
    /** True where the renderer is `lit`: the frame adds the lamps, so its patch
     *  holds only indirect light. */
    realtimeDirect?: boolean;
    twoSided?: boolean;
    /** False where its renderer casts no shadow: it stops no light in the bake, as it stops none in the frame. */
    castsShadows?: boolean;
    /** Absolute path of its `.esmaterial`, whose alpha cutoff sets how much of
     *  it a ray hits. */
    material?: string;
}

/** One box of probes to solve, as the editor's world describes it. */
export interface SceneProbeVolume {
    label: string;
    /** The box is axis-aligned around this world position. */
    center: [number, number, number];
    halfExtents: [number, number, number];
    /** World units between probes. */
    spacing: number;
}

export type { ProbeVolumeDocument };

export interface SceneBakeInput {
    surfaces: SceneBakeSurface[];
    lights: BakeLight[];
    /** Project namespace for parent material UUIDs and authored paths. */
    materialProject?: { root: string; assets?: readonly { uuid: string; path: string }[] };
    probeVolumes?: SceneProbeVolume[];
    /** Atlas column 0 is the sky; a probe's column is its index plus one. */
    reflectionProbes?: SceneReflectionProbe[];
    /** What an escaping ray brings back, and the format the reflection atlas adopts. */
    environment?: BakeEnvironment | null;
    options?: BakeOptions;
}

export interface SceneReflectionProbe {
    entity: number;
    label: string;
    center: [number, number, number];
}

/**
 * Probes one volume may carry. Only the author can choose between a coarser
 * spacing and a smaller box, so a volume past this is refused and named, not
 * quietly thinned.
 */
export const MAX_PROBES_PER_VOLUME = 4096;

/**
 * Probes along one axis. Probes sit on the corners, so a span of one spacing is
 * two probes and a box thinner than half a spacing is one.
 */
export function probeCountFor(half: number, spacing: number): number {
    if (!(half > 0) || !(spacing > 0)) return 1;
    return Math.max(1, Math.round((2 * half) / spacing) + 1);
}

export interface SceneBakeResult {
    atlasBytes: Uint8Array;
    /** Atlas rectangle per input surface, in input order; `null` for a skipped one. */
    scaleOffset: Array<[number, number, number, number] | null>;
    /** Per input surface, the Stationary lights it follows (`meshLightmapFields`); `null` for none. */
    lamps: Array<BakedLamps | null>;
    /** Texels the bake solved. Zero means nothing was lit. */
    lumels: number;
    size: number;
    /** One document per requested volume, in input order; `null` for a refused one. */
    probes: Array<ProbeVolumeDocument | null>;
    /** Null when the scene declared no reflection probe. */
    reflection: ReflectionBakeResult | null;
    warnings: string[];
}

/**
 * An `.esprobes` grid as its file's bytes. The one writer, so the CLI and editor
 * bakes produce the same bytes and an unchanged rebake rewrites nothing.
 */
export function probeDocumentBytes(doc: ProbeVolumeDocument): Uint8Array {
    return encodeProbeFile(doc);
}

/** Stock geometry from the runtime's template, so the bake lays charts out by the
 *  same lightmap UV set the frame samples. */
function builtinGeometry(ref: string, cache: Map<string, MeshData | null>): MeshData | null {
    if (!cache.has(ref)) {
        const template = builtinMeshTemplate(ref);
        cache.set(ref, template ? template.build() : null);
    }
    return cache.get(ref) ?? null;
}

/** @p importer with the settings a bake owns on an atlas of @p size applied — what
 *  claimLightmapImage writes, and what `bake-scene --check` holds a `.meta` to. */
export function claimedLightmapImporter(importer: Record<string, unknown>, size: number): Record<string, unknown> {
    const cap = typeof importer.maxSize === 'number' ? importer.maxSize : 2048;
    return { ...importer, sRGB: false, compress: 'off', wrapMode: 'clamp', maxSize: Math.max(cap, size) };
}

/**
 * The import settings a bake owns on its atlas, reapplied every bake (uuid kept):
 * irradiance, so neither sRGB nor block-compressed; clamped, so a chart's edge
 * cannot wrap; and never downscaled — that bleeds each patch into its neighbours'.
 */
export async function claimLightmapImage(absFile: string, size: number): Promise<void> {
    if (await adoptOrphan(absFile, claimedLightmapImporter({}, size)) !== 'has-meta') return;
    const metaFile = absFile + META_EXT;
    const meta = JSON.parse(await readFile(metaFile, 'utf8')) as { importer?: Record<string, unknown> };
    const importer = meta.importer ?? {};
    const next = claimedLightmapImporter(importer, size);
    if (JSON.stringify(next) === JSON.stringify(importer)) return;
    meta.importer = next;
    await writeFile(metaFile, JSON.stringify(meta, null, 2) + '\n');
}

/** sRGB to linear per byte value; averaging before decoding overstates brightness. */
export const TO_LINEAR = Float64Array.from({ length: 256 }, (_, v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Mean linear colour of the kept texels, and the share a cutout keeps. */
export interface TextureStats {
    mean: [number, number, number];
    coverage: number;
}

/** Averages only texels at or above `cutoff`, since a cutout's holes are not its colour. */
export function statsOf(file: string, cutoff: number): TextureStats | null {
    const png = PNG.sync.read(readFileSync(file));
    let r = 0, g = 0, b = 0, kept = 0;
    const pixels = png.width * png.height;
    if (pixels === 0) return null;
    const floor = cutoff > 0 ? cutoff * 255 : -1;
    const data = png.data;
    for (let i = 0; i < pixels; i++) {
        if (data[i * 4 + 3] < floor) continue;
        r += TO_LINEAR[data[i * 4]];
        g += TO_LINEAR[data[i * 4 + 1]];
        b += TO_LINEAR[data[i * 4 + 2]];
        kept++;
    }
    if (kept === 0) return { mean: [0, 0, 0], coverage: 0 };
    return { mean: [r / kept, g / kept, b / kept], coverage: kept / pixels };
}

const statsKey = (file: string, cutoff: number): string => `${file}|${cutoff}`;

/**
 * Factor times texture mean, as the shader multiplies them. A surface with
 * neither falls back to neutral grey and warns, since that is a guess.
 */
function albedoOf(s: SceneBakeSurface, { file, cutoff }: BakeSurfaceTexture, cache: Map<string, TextureStats | null>,
                  warnings: string[]): { albedo?: [number, number, number]; coverage: number } {
    const factor = s.baseColor;
    if (!file) {
        if (!factor) {
            warnings.push(`${s.label}: no base colour, so light bounces off it as neutral grey`);
        }
        return { albedo: factor, coverage: 1 };
    }
    const key = statsKey(file, cutoff);
    if (!cache.has(key)) {
        try {
            cache.set(key, statsOf(file, cutoff));
        } catch {
            cache.set(key, null);
            warnings.push(`${s.label}: its base colour texture could not be read, so light`
                + ' bounces off it by its colour factor alone');
        }
    }
    const stats = cache.get(key) ?? null;
    if (!stats) return { albedo: factor, coverage: 1 };
    const f = factor ?? [1, 1, 1];
    return { albedo: [stats.mean[0] * f[0], stats.mean[1] * f[1], stats.mean[2] * f[2]],
             coverage: cutoff > 0 ? stats.coverage : 1 };
}

/**
 * Bakes what the caller placed, skipping what cannot receive light and warning.
 * A mesh without a second UV set is not unwrapped here, because that would split
 * vertices the scene already references.
 */
export function bakeSceneLightmap(input: SceneBakeInput): SceneBakeResult {
    const steps = sceneBakeSteps(input);
    let runner: ReturnType<typeof bakeRunner> | null = null;
    for (;;) {
        const next = steps.next();
        if (next.done) return next.value;
        runner ??= bakeRunner(next.value.scene);
        runner(next.value.job, 0, jobLength(next.value));
    }
}

/** Runs each pass of {@link bakeSceneLightmapParallel} over every lumel. */
export interface BakeExecutor {
    run(step: BakeStep): Promise<void>;
    /** {@link statsOf} for many textures at once; `undefined` leaves a file to
     *  statsOf, which reports why it could not be read. */
    textureStats?(files: readonly string[], cutoffs: readonly number[], toLinear: Float64Array):
        Promise<Array<TextureStats | null | undefined>>;
}

/** {@link bakeSceneLightmap} with each pass run by `executor` across its threads. */
export async function bakeSceneLightmapParallel(input: SceneBakeInput,
                                                executor: BakeExecutor): Promise<SceneBakeResult> {
    const averages = new Map<string, TextureStats | null>();
    const textureOf = surfaceTextureReader(input.materialProject);
    if (executor.textureStats) {
        const wanted = new Map<string, { file: string; cutoff: number }>();
        for (const s of input.surfaces) {
            if (s.holdsStill === false) continue;
            const { file, cutoff } = textureOf(s);
            if (file) wanted.set(statsKey(file, cutoff), { file, cutoff });
        }
        const list = [...wanted];
        const got = await executor.textureStats(list.map(([, w]) => w.file), list.map(([, w]) => w.cutoff),
                                                TO_LINEAR);
        list.forEach(([key], k) => { if (got[k] !== undefined) averages.set(key, got[k]!); });
    }
    const steps = sceneBakeSteps(input, averages, textureOf);
    for (;;) {
        const next = steps.next();
        if (next.done) return next.value;
        await executor.run(next.value);
    }
}

/**
 * Gives a light that follows the environment's sun that sun, rotated with the
 * environment and scaled by ambient like the panorama, and swaps the sky for its
 * sunless irradiance, as the frame does. A follower with no sun is dropped with a warning.
 */
export function resolveEnvironmentSun(lights: readonly BakeLight[],
                                      environment: BakeEnvironment | null | undefined,
                                      ambient: readonly [number, number, number],
                                      warnings: string[]):
    { lights: BakeLight[]; environment: BakeEnvironment | null | undefined } {
    if (!lights.some((l) => l.followsEnvironmentSun)) return { lights: [...lights], environment };
    const sun = environment?.document.sun;
    if (!environment || !sun) {
        warnings.push('a light follows the environment\'s sun, and '
            + (environment ? 'the environment has none' : 'the scene has no environment')
            + ' — it is left out of the bake');
        return { lights: lights.filter((l) => !l.followsEnvironmentSun), environment };
    }
    const a = ((environment.rotation ?? 0) * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a);
    const [x, y, z] = sun.direction;
    const toward: [number, number, number] = [c * x + s * z, y, -s * x + c * z];
    return {
        lights: lights.map((l) => (!l.followsEnvironmentSun ? l : {
            ...l,
            direction: [-toward[0], -toward[1], -toward[2]] as const,
            color: [sun.color[0] * ambient[0] * l.color[0], sun.color[1] * ambient[1] * l.color[1],
                    sun.color[2] * ambient[2] * l.color[2]] as const,
        })),
        environment: { ...environment, document: { ...environment.document, irradiance: sun.skyIrradiance } },
    };
}

/**
 * @param averages Texture stats by file and cutoff, decoded once however many
 *        surfaces share them. A driver may fill it ahead.
 */
function* sceneBakeSteps(input: SceneBakeInput, averages = new Map<string, TextureStats | null>(),
                         textureOf = surfaceTextureReader(input.materialProject)): Generator<BakeStep, SceneBakeResult, void> {
    const warnings: string[] = [];
    const { lights, environment } = resolveEnvironmentSun(input.lights, input.environment,
                                                          input.options?.ambient ?? [0, 0, 0], warnings);
    const surfaces: BakeSurface[] = [];
    const occluders: BakeSurface[] = [];
    const slot: number[] = [];
    let moving = 0;
    const builtins = new Map<string, MeshData | null>();

    for (let i = 0; i < input.surfaces.length; i++) {
        const s = input.surfaces[i];
        let mesh;
        try {
            mesh = s.builtinRef ? builtinGeometry(s.builtinRef, builtins)
                                : decodeMesh(new Uint8Array(readFileSync(s.meshFile)));
        } catch (err) {
            warnings.push(`${s.label}: ${(err as Error).message}`);
            continue;
        }
        if (!mesh) {
            warnings.push(`${s.label}: "${s.builtinRef}" is not stock geometry this build has`);
            continue;
        }
        if (s.holdsStill === false) {
            moving++;
            continue;
        }
        if (!mesh.channels.some((c) => c.semantic === MeshChannel.TexCoord1)) {
            // Casting no shadow and taking no bake, it plays no part at all.
            if (s.castsShadows === false) continue;
            warnings.push(`${s.label}: no second UV set, so it receives no baked light (it still shadows the bake`
                + ' and hides the sky from the probes) — turn on Generate Lightmap UVs in its model\'s import'
                + ' settings and reimport');
            occluders.push({ mesh, transform: s.transform, label: s.label, twoSided: s.twoSided,
                             coverage: albedoOf(s, textureOf(s), averages, warnings).coverage });
            continue;
        }
        slot.push(i);
        const { albedo, coverage } = albedoOf(s, textureOf(s), averages, warnings);
        // One that casts no shadow lets every ray through: it takes the bake and stops none of it.
        surfaces.push({ mesh, transform: s.transform, albedo, coverage: s.castsShadows === false ? 0 : coverage, label: s.label,
                        realtimeDirect: s.realtimeDirect, twoSided: s.twoSided });
    }

    const requested = input.probeVolumes ?? [];
    const grids: ProbeGrid[] = [];
    const gridSlot: number[] = [];
    for (let i = 0; i < requested.length; i++) {
        const v = requested[i];
        const counts = v.halfExtents.map((h) => probeCountFor(h, v.spacing)) as
            [number, number, number];
        const total = counts[0] * counts[1] * counts[2];
        // A sparse grid solves the finest spacing only near geometry, so the cap
        // grows eightfold per level. The runtime atlas still turns away a volume
        // it cannot hold, which is then read per object.
        const levels = Math.max(1, Math.floor(input.options?.probeLevels ?? 1));
        const cap = MAX_PROBES_PER_VOLUME * 8 ** (levels - 1);
        if (total > cap) {
            warnings.push(`${v.label}: ${counts.join('x')} probes is past the ${cap}`
                + ` one volume may carry at ${levels} probe level(s) — raise its spacing, shrink its box`
                + (levels < 4 ? ' or raise BakedLighting probeLevels' : ''));
            continue;
        }
        gridSlot.push(i);
        grids.push({
            min: [v.center[0] - v.halfExtents[0], v.center[1] - v.halfExtents[1],
                  v.center[2] - v.halfExtents[2]],
            max: [v.center[0] + v.halfExtents[0], v.center[1] + v.halfExtents[1],
                  v.center[2] + v.halfExtents[2]],
            resolution: counts,
        });
    }
    if (moving > 0 && grids.length === 0) {
        warnings.push(`${moving} object(s) move, and no probe volume lights them — they take`
            + ' only real-time light. Add a LightProbeVolume covering where they go.');
    }
    const probes: Array<ProbeVolumeDocument | null> = requested.map(() => null);
    // Reflections are captured in the same light field the surfaces are baked
    // in, so a mirror and the wall it mirrors agree.
    const ambient = input.options?.ambient ?? [0, 0, 0];
    const reflectionProbes = input.reflectionProbes ?? [];
    const reflectionOptions = {
        reflectionProbes: reflectionProbes.map((p) => p.center),
        reflectionSky: bakeSky(environment, ambient),
        sky: irradianceSky(environment, ambient),
    };
    const packReflections = (panoramas: CapturedPanorama[]): ReflectionBakeResult | null => {
        if (reflectionProbes.length === 0) return null;
        const packed = bakeSceneReflections({ panoramas, environment: environment, ambient });
        for (const w of packed.warnings) warnings.push(w);
        return packed;
    };
    const asDocument = (grid: ProbeGrid, sh: Float32Array, sky: Float32Array | undefined,
                        bricks: Int32Array | null): ProbeVolumeDocument => ({
        version: bricks ? PROBE_FILE_SPARSE_VERSION : PROBE_FILE_VERSION,
        resolution: [grid.resolution[0], grid.resolution[1], grid.resolution[2]],
        irradiance: sh,
        ...(sky ? { skyVisibility: sky } : {}),
        ...(bricks ? { bricks } : {}),
    });

    if (surfaces.length === 0) {
        warnings.push('nothing in this scene can receive baked light');
        // Probe volumes are still solved for a scene with no lightmapped surface.
        const empty = yield* bakeLightmapSteps([], lights,
                                               { ...input.options, probeGrids: grids, occluders, ...reflectionOptions });
        gridSlot.forEach((at, k) => {
            probes[at] = asDocument(grids[k], empty.probes[k], empty.probeSkyVisibility[k], empty.probeBricks[k] ?? null);
        });
        return {
            atlasBytes: encodeRgbaPng(1, 1, new Uint8Array([0, 0, 0, 255])),
            scaleOffset: input.surfaces.map(() => null),
            lamps: input.surfaces.map(() => null),
            lumels: 0, size: 1, probes,
            reflection: packReflections(empty.reflections),
            warnings,
        };
    }

    const result = yield* bakeLightmapSteps(surfaces, lights,
                                            { ...input.options, probeGrids: grids, occluders, ...reflectionOptions });
    result.shared.forEach((share, k) => {
        if (share > 0.25) {
            warnings.push(`${surfaces[k]!.label ?? `surface ${k}`}: its lightmap UVs lay`
                + ` ${Math.round(share * 100)}% of its texels over one another, so those parts share`
                + ' one texel\'s light — turn on Generate Lightmap UVs in its model\'s import settings'
                + ' and reimport');
        }
    });
    const scaleOffset: Array<[number, number, number, number] | null> =
        input.surfaces.map(() => null);
    const lamps: Array<BakedLamps | null> = input.surfaces.map(() => null);
    slot.forEach((at, k) => { scaleOffset[at] = result.scaleOffset[k]; lamps[at] = result.lamps[k] ?? null; });
    warnings.push(...result.notes);
    gridSlot.forEach((at, k) => {
        probes[at] = asDocument(grids[k], result.probes[k], result.probeSkyVisibility[k], result.probeBricks[k] ?? null);
    });

    return {
        atlasBytes: encodeRgbaPng(result.size, result.size, lightmapImage(result.pixels, result.size)),
        scaleOffset,
        lamps,
        lumels: result.lumels,
        size: result.size,
        probes,
        reflection: packReflections(result.reflections),
        warnings,
    };
}
