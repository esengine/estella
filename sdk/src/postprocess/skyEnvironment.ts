// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  skyEnvironment.ts
 * @brief The Sky Atmosphere as the scene's environment: the light the sky sends down, and what a surface sees of it.
 *
 * @details With Sky Atmosphere's **Light the Scene** on, the dome the effect draws is worked out here too, on the CPU, by the
 *          same expressions (single scattering through the air, the cloud slab marched against the same noise), as a small
 *          panorama of radiance. That panorama is made into an environment the way an imported `.hdr` is (nine irradiance
 *          coefficients and a prefiltered octahedral reflection, lightmap/environmentAtlas) and handed to the frame as its sky
 *          environment, which every Ambient light that names no environment of its own then lights with: its colour and
 *          intensity scale it, as they scale an imported one.
 *
 *          The sun's disc is left out: the directional light the sky follows is the sun's direct light, and counting the disc
 *          in the environment as well would light the scene twice from it. A night sky's moon and stars are left out for
 *          the same kind of reason (they are points, and the nine coefficients cannot hold them); its glow is kept.
 *
 *          A sky that changes (a sun that moves, a weather coming in, clouds drifting) is worked out again, at most once a
 *          second, and only when what it is made from has moved by more than can be seen in its light.
 */
import { getEffectDef, uniformInUnits } from './effects';
import { BETA_O, ozoneDensity, ozoneDepth } from './skyOzone';
import { airBetaOf } from './airScatter';
import type { BlendedEffect } from './volumeBlending';
import { marshallingCore, type MarshallingCore } from '../asset/loaders/engineCore';
import { nativeEngineApi, type EngineApi } from '../ecs/bridge/engineApi';
import { projectIrradianceSH, prefilterOctahedral, samplePanorama, type Panorama } from '../lightmap/environmentAtlas';
import { panoramaDirection } from '../lightmap/panorama';
import { createTextureFromPixels } from '../runtime/runtimeAssets';
import { getResourceManager } from '../wasm/resourceManager';
import { TextureContent } from '../wasm';
import type { ESEngineModule } from '../wasm';
import { withScratch } from '../wasm/wasmScratch';
import { log } from '../util/logger';
import { CUSTOM_SKY_HEIGHT, CUSTOM_SKY_WIDTH, decodeSkyCapture } from './customSky';
import { cloudAnchorOf, cloudExtinction, cloudSlabAbove, skyCloudOvercast, CLOUD_MIN_COVERAGE, CLOUD_SHADOW_FULL_SUN_HEIGHT, CLOUD_SHADOW_MIN_SUN_HEIGHT, CLOUD_SUN_TWILIGHT_END, OVERCAST_CLOUD_COVERAGE, UPPER_CLOUD_BASE_FADE_END, UPPER_CLOUD_QUADRATURE, UPPER_CLOUD_SUN_SAMPLE_LIMIT_KM, UPPER_CLOUD_TOP_FADE_START } from './cloudShadowParams';

/** What the sky is made from: the effect's resolved parameters and the direction toward the sun. */
export interface SkyEnvironmentInput {
    /** Toward the sun, unit. */
    sun: [number, number, number];
    params: (name: string) => number;
    /** Whether the frame lights in linear space. The sky is worked out as light either way; a gamma frame is lit by the codes of it. */
    linear: boolean;
    cloudSteps?: number;
    /** World position of the view for a spherical sky. */
    eye?: { x: number; y: number; z: number };
    /** The air's Rayleigh coefficients per kilometre, from its Air Colour and Air Density ({@link skyAirOf}); the Earth's when left out. */
    air?: readonly [number, number, number];
    /** The haze's colour ({@link skyHazeOf}); white when left out. */
    haze?: readonly [number, number, number];
    /** The colour the ground gives its light back in ({@link skyGroundOf}); white when left out. */
    ground?: readonly [number, number, number];
}

// The constants of the effect's own shader (sources/atmosphere.ts): kilometres, per kilometre.
export const SKY_GROUND_RADIUS_KM = 6360;
export const SKY_ATMOSPHERE_RADIUS_KM = 6420;
export const SKY_SUN_RADIUS_DEGREES = 0.265;
/**
 * The ground and the top of the air of the sky being worked out, kilometres from its centre: the Earth's, or a planet's (`u_skyGroundKm`, which
 * applyPlanetSky sets from the planet's radius) with the same air over it. Set with the air by {@link withAir}, as BETA_R is.
 */
let R_E = SKY_GROUND_RADIUS_KM;
let R_A = SKY_ATMOSPHERE_RADIUS_KM;
const groundOf = (km: number): number => (km > 0 ? km : SKY_GROUND_RADIUS_KM);
/**
 * How thick the air is against the Earth's (`u_airScale`, 1 the Earth's): the sky is worked out over a ground and from a height that many times
 * larger, so the air over a ten-kilometre world is a thin shell round it as the Earth's is round the Earth, and from the ground the dome is the same.
 */
const airScaleOf = (P: SkyEnvironmentInput['params']): number => { const s = P('u_airScale'); return s > 0 ? s : 1; };

function skyHorizonY(altitude: number, ground = R_E): number {
    const radius = ground + altitude;
    return -Math.sqrt(altitude * (ground + radius)) / radius;
}
const EARTH_AIR = airBetaOf(undefined, 1);
const WHITE: readonly [number, number, number] = [1, 1, 1];
/** The haze's colour, the effect's Haze Colour. */
let HAZE: readonly [number, number, number] = WHITE;
/**
 * The Rayleigh coefficients of the sky being worked out: set from its input by the two ways in ({@link skyRadianceAt},
 * {@link skyPanorama}) for every march under them, and put back after, so the march's functions need not carry it.
 */
let BETA_R: readonly [number, number, number] = EARTH_AIR;
function withAir<T>(input: SkyEnvironmentInput, run: () => T): T {
    const before = BETA_R, hazeBefore = HAZE, groundBefore = R_E, topBefore = R_A;
    BETA_R = input.air ?? EARTH_AIR;
    HAZE = input.haze ?? WHITE;
    R_E = groundOf(input.params('u_skyGroundKm')) / airScaleOf(input.params);
    R_A = R_E + (SKY_ATMOSPHERE_RADIUS_KM - SKY_GROUND_RADIUS_KM);
    try { return run(); } finally { BETA_R = before; HAZE = hazeBefore; R_E = groundBefore; R_A = topBefore; }
}
const BETA_M = 0.021;
const H_R = 8;
const H_M = 1.2;
const SUN_I = 22;
const SKY_GLOW = 0.03;
const fract = (x: number): number => x - Math.floor(x);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp01 = (x: number): number => Math.min(Math.max(x, 0), 1);
const smoothstep = (a: number, b: number, x: number): number => {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
};
const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/**
 * A panorama of light as what a frame is lit by. A gamma frame multiplies codes, a surface's by its light's, so the sky's light
 * reaches it as codes too: as light, a noon sky lit a gamma scene a third as bright as it lit a linear one.
 */
export function skyForFrame(panorama: Panorama, linear: boolean): Panorama {
    if (linear) return panorama;
    return { ...panorama, rgb: panorama.rgb.map((c) => toSrgb(Math.max(c, 0))) };
}

function hash13(x: number, y: number, z: number): number {
    let px = fract(x * 0.1031), py = fract(y * 0.1031), pz = fract(z * 0.1031);
    const d = px * (pz + 31.32) + py * (py + 31.32) + pz * (px + 31.32);
    px += d; py += d; pz += d;
    return fract((px + py) * pz);
}

function vnoise(x: number, y: number, z: number): number {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    let fx = x - ix, fy = y - iy, fz = z - iz;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
    const a = mix(hash13(ix, iy, iz), hash13(ix + 1, iy, iz), fx);
    const b = mix(hash13(ix, iy + 1, iz), hash13(ix + 1, iy + 1, iz), fx);
    const c = mix(hash13(ix, iy, iz + 1), hash13(ix + 1, iy, iz + 1), fx);
    const d = mix(hash13(ix, iy + 1, iz + 1), hash13(ix + 1, iy + 1, iz + 1), fx);
    return mix(mix(a, b, fy), mix(c, d, fy), fz);
}

/** Half the chord along a unit ray through a sphere, or -1 for a miss. */
function sphereHalfChord(radiusSquared: number, along: number, radius: number): number {
    const discriminant = along * along - (radiusSquared - radius * radius);
    return discriminant < 0 ? -1 : Math.sqrt(discriminant);
}

/** Sample closest to dense air, with the turning point measured along the visible segment. */
function skyStepFraction(t: number, turn: number): number {
    if (t < turn) return t * (2 - t / turn);
    const beyond = t - turn;
    return turn < 1 ? turn + beyond * beyond / (1 - turn) : 1;
}

/** Fade the ground backdrop into the real ground-facing ray in the thin upper atmosphere. */
function orbitalScatterWeight(radius: number): number {
    return smoothstep(R_A - 2 * H_R, R_A, radius);
}

/** Optical depths to the top of the atmosphere from p along d, using |p|² and p·d. Null when the planet blocks the ray. */
function lightDepth(pp: number, b: number): [number, number, number] | null {
    // Match the atmosphere shader: an inward ray starting on the surface hits at t = 0.
    if (b < 0 && b * b >= pp - R_E * R_E) return null;
    const halfChord = sphereHalfChord(pp, b, R_A);
    if (halfChord < 0) return [0, 0, 0];
    const start = Math.max(0, -b - halfChord);
    const len = -b + halfChord - start;
    if (len <= 0) return [0, 0, 0];
    // Use the shader's high-quality spacing: the densest air is near the start of an outgoing ray.
    // Rays that first descend keep nearly uniform spacing to sample the denser air farther along.
    const steps = 4;
    const focus = smoothstep(-0.02 * R_E, 0, b + start);
    const stepSize = len / steps;
    const growth = focus * stepSize / steps;
    let ds = (1 - focus) * stepSize + growth;
    let mid = start + ds * 0.5;
    let r = 0, m = 0;
    for (let j = 0; j < steps; j++) {
        // Use the same two Gauss–Legendre nodes as the sky drawn behind the scene.
        const offset = ds * 0.2886751346;
        const t0 = mid - offset, t1 = mid + offset;
        const h0 = Math.sqrt(Math.max(pp + t0 * (2 * b + t0), 0)) - R_E;
        const h1 = Math.sqrt(Math.max(pp + t1 * (2 * b + t1), 0)) - R_E;
        r += (Math.exp(-h0 / H_R) + Math.exp(-h1 / H_R)) * (0.5 * ds);
        m += (Math.exp(-h0 / H_M) + Math.exp(-h1 / H_M)) * (0.5 * ds);
        mid += ds + growth;
        ds += 2 * growth;
    }
    return [r, m, ozoneDepth(R_E, pp, b)];
}

function directSunTransmission(sun: readonly number[], altitude: number, haze: number): number[] {
    const radius = R_E + altitude;
    const depth = lightDepth(radius * radius, radius * sun[1]!);
    return depth ? BETA_R.map((r, c) => Math.exp(-(r * depth[0] + BETA_M * haze * 1.1 * depth[1] + BETA_O[c]! * depth[2]))) : [0, 0, 0];
}

// Mean transmittance through one uniform step, matching the sky shader.
function meanStepTransmission(tau: number, transmission: number): number {
    return tau < 1e-3 ? 1 - 0.5 * tau : (1 - transmission) / tau;
}

interface SkyRayStep {
    rayleigh: number;
    mie: number;
    toEyeR: number;
    toEyeG: number;
    toEyeB: number;
    sunSampleDistance: number;
    sunSampleRadiusSquared: number;
}

interface SkyRayPath {
    steps: readonly SkyRayStep[];
    transmission: readonly [number, number, number];
}

const VACUUM_RAY: SkyRayPath = { steps: [], transmission: [1, 1, 1] };

/** Segment geometry and view extinction depend on elevation, independent of the ray's azimuth. */
function skyRayPath(viewY: number, alt: number, haze: number, stopAtGround: boolean): SkyRayPath {
    const oy = R_E + alt;
    const radiusSquared = oy * oy;
    const along = oy * viewY;
    const halfChord = sphereHalfChord(radiusSquared, along, R_A);
    const start = Math.max(0, -along - halfChord);
    let end = -along + halfChord;
    if (stopAtGround) {
        const ground = sphereHalfChord(radiusSquared, along, R_E);
        if (ground >= 0) end = -along - ground;
    }
    const len = end - start;
    if (halfChord < 0 || len <= 0) return VACUUM_RAY;
    const turn = clamp01((-along - start) / len) * (stopAtGround ? 1 : orbitalScatterWeight(oy));
    const N = 16;
    const steps: SkyRayStep[] = [];
    let viewR = 1, viewG = 1, viewB = 1;
    const kM = BETA_M * haze * 1.1;
    for (let i = 0; i < N; i++) {
        const a = skyStepFraction(i / N, turn), b = skyStepFraction((i + 1) / N, turn);
        const ds = len * (b - a), t = start + len * (a + b) * 0.5;
        const h = Math.sqrt(radiusSquared + t * (2 * along + t)) - R_E;
        const dR = Math.exp(-h / H_R) * ds, dM = Math.exp(-h / H_M) * ds, dO = ozoneDensity(h) * ds;
        const tauR = BETA_R[0] * dR + kM * dM + BETA_O[0] * dO;
        const tauG = BETA_R[1] * dR + kM * dM + BETA_O[1] * dO;
        const tauB = BETA_R[2] * dR + kM * dM + BETA_O[2] * dO;
        const stepR = Math.exp(-tauR), stepG = Math.exp(-tauG), stepB = Math.exp(-tauB);
        const toEyeR = viewR * meanStepTransmission(tauR, stepR);
        const toEyeG = viewG * meanStepTransmission(tauG, stepG);
        const toEyeB = viewB * meanStepTransmission(tauB, stepB);
        viewR *= stepR; viewG *= stepG; viewB *= stepB;
        // Use the green channel to locate the view-transmission-weighted sunlight sample.
        const centroid = tauG < 0.1 ? 0.5 - tauG / 12 : 1 / tauG - stepG / (1 - stepG);
        const sunSampleDistance = t + ds * (centroid - 0.5);
        const sunSampleRadiusSquared = radiusSquared + sunSampleDistance * (2 * along + sunSampleDistance);
        steps.push({ rayleigh: dR, mie: dM, toEyeR, toEyeG, toEyeB, sunSampleDistance, sunSampleRadiusSquared });
    }
    return { steps, transmission: [viewR, viewG, viewB] };
}

/** Single scattering and an approximation to the remaining sky glow along one ray. */
function scatter(dir: readonly number[], sun: readonly number[], alt: number, haze: number, stopAtGround: boolean,
                 out: Float64Array, path = skyRayPath(dir[1]!, alt, haze, stopAtGround)): void {
    if (path.steps.length === 0) { out.fill(0); return; }
    const mu = dir[0]! * sun[0]! + dir[1]! * sun[1]! + dir[2]! * sun[2]!;
    // The sun ray starts at the eye plus the view direction times the sample distance.
    const sunAtEye = (R_E + alt) * sun[1]!;
    const g = 0.76;
    const phaseR = 3 / (16 * Math.PI) * (1 + mu * mu);
    const phaseM = 3 / (8 * Math.PI) * ((1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * (1 + g * g - 2 * g * mu) ** 1.5);
    let rR = 0, rG = 0, rB = 0, mR = 0, mG = 0, mB = 0, gR = 0, gG = 0, gB = 0;
    const kM = BETA_M * haze * 1.1;
    for (const step of path.steps) {
        const { rayleigh: dR, mie: dM, toEyeR, toEyeG, toEyeB, sunSampleDistance, sunSampleRadiusSquared } = step;
        const ol = lightDepth(sunSampleRadiusSquared, sunAtEye + sunSampleDistance * mu);
        if (!ol) continue;
        const sr = Math.exp(-(BETA_R[0] * ol[0] + kM * ol[1] + BETA_O[0] * ol[2]));
        const sg = Math.exp(-(BETA_R[1] * ol[0] + kM * ol[1] + BETA_O[1] * ol[2]));
        const sb = Math.exp(-(BETA_R[2] * ol[0] + kM * ol[1] + BETA_O[2] * ol[2]));
        const grey = (sr + sg + sb) / 3, hazeHere = BETA_M * haze * dM;
        gR += toEyeR * (sr + grey) * 0.5 * (BETA_R[0] * dR + hazeHere * HAZE[0]);
        gG += toEyeG * (sg + grey) * 0.5 * (BETA_R[1] * dR + hazeHere * HAZE[1]);
        gB += toEyeB * (sb + grey) * 0.5 * (BETA_R[2] * dR + hazeHere * HAZE[2]);
        rR += toEyeR * sr * dR; rG += toEyeG * sg * dR; rB += toEyeB * sb * dR;
        mR += toEyeR * sr * dM; mG += toEyeG * sg * dM; mB += toEyeB * sb * dM;
    }
    const kMs = BETA_M * haze * phaseM;
    out[0] = (rR * BETA_R[0] * phaseR + mR * kMs * HAZE[0] + gR * SKY_GLOW) * SUN_I;
    out[1] = (rG * BETA_R[1] * phaseR + mG * kMs * HAZE[1] + gG * SKY_GLOW) * SUN_I;
    out[2] = (rB * BETA_R[2] * phaseR + mB * kMs * HAZE[2] + gB * SKY_GLOW) * SUN_I;
}

interface CloudParams {
    coverage: number; base: number; thick: number; alt: number; scale: number; softness: number; evolve: number;
    silver: number; brightness: number; driftX: number; driftZ: number; steps: number;
    c2: { coverage: number; base: number; thick: number; scale: number; driftX: number; driftZ: number };
}

function cloudDensity(x: number, y: number, z: number, p: CloudParams, octaves: number): number {
    const h = clamp01((y - p.base) / p.thick);
    const shape = smoothstep(0, 0.14, h) * smoothstep(1, 0.55, h);
    if (shape <= 0) return 0;
    const k = 0.32 * p.scale;
    const qx = x * k, qy = (y * 1.8 + p.evolve) * k, qz = z * k;
    let n = vnoise(qx, qy, qz) * 0.58 + vnoise(qx * 2.13, qy * 2.13, qz * 2.13) * 0.28;
    n += octaves > 2 ? vnoise(qx * 4.7, qy * 4.7, qz * 4.7) * 0.14 : 0.07;
    let d = smoothstep(1 - p.coverage, 1 - p.coverage + p.softness, n) * shape;
    if (octaves > 2 && d > 0 && d < 0.9) d = Math.max(d - (1 - d) * vnoise(qx * 11, qy * 11, qz * 11) * 0.55, 0);
    return d;
}

function upperCloudField(x: number, y: number, z: number, p: CloudParams): number {
    const c = p.c2;
    const k = 0.32 * c.scale;
    const qx = x * k, qy = (y * 3 + p.evolve * 1.7) * k, qz = z * k;
    const n = vnoise(qx, qy, qz) * 0.62 + vnoise(qx * 2.31, qy * 2.31, qz * 2.31) * 0.38;
    return smoothstep(1 - c.coverage, 1 - c.coverage + 0.3, n);
}

// Same integral as upperCloudColumn in the atmosphere shader.
function upperCloudColumn(h: number): number {
    const integral = (t: number) => t * t * t * (1 - 0.5 * t);
    const topWidth = 1 - UPPER_CLOUD_TOP_FADE_START;
    if (h >= UPPER_CLOUD_TOP_FADE_START) return topWidth * integral((1 - h) / topWidth);
    const topArea = 0.5 * topWidth;
    if (h >= UPPER_CLOUD_BASE_FADE_END) return topArea + UPPER_CLOUD_TOP_FADE_START - h;
    return topArea + UPPER_CLOUD_TOP_FADE_START - UPPER_CLOUD_BASE_FADE_END
        + UPPER_CLOUD_BASE_FADE_END * (0.5 - integral(h / UPPER_CLOUD_BASE_FADE_END));
}

function upperCloudOpticalDepth(x: number, y: number, z: number, sun: readonly number[], sigma: number, p: CloudParams): number {
    const c = p.c2;
    const top = c.base + c.thick;
    if (y >= top) return 0;
    const t = (0.5 * (Math.max(c.base, y) + top) - y) / sun[1]!;
    const h = clamp01((y - c.base) / c.thick);
    return upperCloudField(x + sun[0]! * t + c.driftX, y + sun[1]! * t, z + sun[2]! * t + c.driftZ, p)
        * sigma * c.thick * upperCloudColumn(h) / sun[1]!;
}

function upperCloudIntervalLight(viewDepth: number, sunStart: number, sunEnd: number): number {
    const end = sunEnd + viewDepth;
    const delta = Math.abs(end - sunStart);
    const mean = delta > 0 ? -Math.expm1(-delta) / delta : 1;
    return viewDepth * Math.exp(-Math.min(sunStart, end)) * mean;
}

function cloudPhase(cosS: number, silver: number): number {
    const G = 0.86;
    return 0.42 + 0.018 * silver * (1 - G * G) / (1 + G * G - 2 * G * cosS) ** 1.5;
}

/** The cloud slab along dir as colour * T + L (the effect's `cloudLayer`), with the march's jitter at its middle. */
function cloudLayer(dir: readonly number[], sun: readonly number[], dome: Float64Array, haze: number,
                    nightGlow: readonly number[], overcast: number, p: CloudParams, L: Float64Array): number {
    L[0] = 0; L[1] = 0; L[2] = 0;
    let T = 1;
    const fade = smoothstep(0.01, 0.14, dir[1]!);
    const cosS = dir[0]! * sun[0]! + dir[1]! * sun[1]! + dir[2]! * sun[2]!;
    const amb = [dome[0]! * 0.7 + nightGlow[0]!, dome[1]! * 0.7 + nightGlow[1]!, dome[2]! * 0.7 + nightGlow[2]!];
    const eyeSun = directSunTransmission(sun, p.alt, haze);
    const eyeWeight = smoothstep(0, CLOUD_SUN_TWILIGHT_END, sun[1]!);
    const cloudLight = (base: number, thick: number) => {
        const center = 0.5 * (Math.max(p.alt, base) + base + thick);
        const transmission = eyeWeight === 1 ? eyeSun : directSunTransmission(sun, center, haze)
            .map((v, c) => mix(v, eyeSun[c]!, eyeWeight));
        return transmission.map(v => v * 1.2 * p.brightness);
    };
    const [lowerExtinction, upperExtinction] = cloudExtinction(overcast);
    if (p.coverage > CLOUD_MIN_COVERAGE) {
        const sunL = cloudLight(p.base, p.thick);
        const tb = Math.max(p.base - p.alt, 0) / dir[1]!;
        const tt = Math.min((p.base + p.thick - p.alt) / dir[1]!, tb + p.thick * 6);
        const STEPS = p.steps;
        const ds = (tt - tb) / STEPS;
        const sigma = lowerExtinction;
        const upperShade = p.c2.coverage > CLOUD_MIN_COVERAGE && p.c2.base + p.c2.thick > Math.max(p.alt, p.base)
            ? smoothstep(CLOUD_SHADOW_MIN_SUN_HEIGHT, CLOUD_SHADOW_FULL_SUN_HEIGHT, sun[1]!) : 0;
        const phase = cloudPhase(cosS, p.silver);
        let trans = 1, lr = 0, lg = 0, lb = 0;
        for (let i = 0; i < STEPS && trans >= 0.02; i++) {
            const t = tb + (i + 0.5) * ds;
            const x = dir[0]! * t + p.driftX, y = p.alt + dir[1]! * t, z = dir[2]! * t + p.driftZ;
            const d = cloudDensity(x, y, z, p, 3);
            if (d < 0.002) continue;
            let tau = 0;
            const reach = Math.max(p.thick, 0.5) * 0.14;
            for (let k = 1; k <= 3; k++) {
                const along = reach * k * k;
                tau += cloudDensity(x + sun[0]! * along, y + sun[1]! * along, z + sun[2]! * along, p, 2) * reach * (2 * k - 1) * sigma;
            }
            let energy = (Math.exp(-tau * 1.1) + 0.25 * Math.exp(-tau * 0.25)) * mix(1, 1 - Math.exp(-(d * sigma * ds + tau) * 3), 0.5);
            if (upperShade > 0) {
                const upperDepth = upperCloudOpticalDepth(dir[0]! * t, y, dir[2]! * t, sun, upperExtinction, p);
                energy *= mix(1, Math.exp(-upperDepth), upperShade);
            }
            const tr = Math.exp(-d * sigma * ds);
            const w = trans * (1 - tr);
            lr += w * (sunL[0]! * energy * phase * 2 + amb[0]!);
            lg += w * (sunL[1]! * energy * phase * 2 + amb[1]!);
            lb += w * (sunL[2]! * energy * phase * 2 + amb[2]!);
            trans *= tr;
        }
        T = mix(1, trans, fade);
        L[0] = lr * fade; L[1] = lg * fade; L[2] = lb * fade;
    }
    const c2 = p.c2;
    if (c2.coverage > CLOUD_MIN_COVERAGE) {
        const sunL = cloudLight(c2.base, c2.thick);
        const tb = Math.max(c2.base - p.alt, 0) / dir[1]!;
        const tt = Math.max(c2.base + c2.thick - p.alt, 0) / dir[1]!;
        const steps = Math.max(2, Math.round(p.steps * UPPER_CLOUD_QUADRATURE.length / SKY_CLOUD_STEPS));
        const samples = UPPER_CLOUD_QUADRATURE[Math.min(steps, UPPER_CLOUD_QUADRATURE.length) - 1]!;
        const span = tt - tb;
        const sigma = upperExtinction;
        const phase = cloudPhase(cosS, p.silver);
        const start = clamp01((p.alt - c2.base) / c2.thick);
        let h = start;
        let above = upperCloudColumn(h);
        const fullColumn = upperCloudColumn(0);
        const viewScale = sigma * c2.thick / dir[1]!;
        const sunY = sun[1]!;
        const sunSlope = Math.max(Math.abs(sunY), 1e-5);
        const sunScale = sigma * c2.thick / sunSlope;
        const boundary = sunY >= 0 ? c2.base + c2.thick : c2.base;
        let trans = 1, lr = 0, lg = 0, lb = 0;
        for (let i = 0; i < samples.length; i++) {
            const [at, weight] = samples[i]!;
            const t = tb + at * span;
            const x = dir[0]! * t + c2.driftX, y = p.alt + dir[1]! * t, z = dir[2]! * t + c2.driftZ;
            h = i === samples.length - 1 ? 1 : Math.min(1, h + weight * (1 - start));
            const nextAbove = upperCloudColumn(h);
            const viewDepth = upperCloudField(x, y, z, p) * viewScale * Math.max(above - nextAbove, 0);
            if (viewDepth > 0) {
                const offset = Math.min(0.5 * Math.abs(boundary - y) / sunSlope, UPPER_CLOUD_SUN_SAMPLE_LIMIT_KM);
                const sunDensity = upperCloudField(x + sun[0]! * offset, y + sunY * offset, z + sun[2]! * offset, p) * sunScale;
                const sunStart = (sunY >= 0 ? above : fullColumn - above) * sunDensity;
                const sunEnd = (sunY >= 0 ? nextAbove : fullColumn - nextAbove) * sunDensity;
                const e = trans * upperCloudIntervalLight(viewDepth, sunStart, sunEnd) * phase * 2;
                const w = trans * -Math.expm1(-viewDepth);
                lr += sunL[0]! * e + amb[0]! * w; lg += sunL[1]! * e + amb[1]! * w; lb += sunL[2]! * e + amb[2]! * w;
                trans *= Math.exp(-viewDepth);
            }
            above = nextAbove;
        }
        trans = mix(1, trans, fade);
        lr *= fade; lg *= fade; lb *= fade;
        if (c2.base >= p.base) { L[0] += T * lr; L[1] += T * lg; L[2] += T * lb; }
        else { L[0] = lr + trans * L[0]!; L[1] = lg + trans * L[1]!; L[2] = lb + trans * L[2]!; }
        T *= trans;
    }
    return T;
}

/**
 * The sky the effect draws along `dir`, without the sun's disc, the moon or the stars: the dome, the glow a night keeps, the
 * clouds over it and the grey an overcast lends it. In the frame's units, before exposure.
 */
export function skyRadianceAt(dir: readonly number[], input: SkyEnvironmentInput, out: Float64Array): void {
    withAir(input, () => skyRadianceAndClouds(dir, input, out));
}

/** {@link skyRadianceAt}, answering also how much of the light behind the clouds along dir comes through them (1 = clear). */
function skyRadianceAndClouds(dir: readonly number[], input: SkyEnvironmentInput, out: Float64Array,
                             path?: SkyRayPath, forceOrbital = false): number {
    let through = 1;
    const P = input.params;
    const sun = input.sun;
    const overcast = clamp01(P('u_overcast'));
    const haze = P('u_haze') * (1 + overcast * 2);
    const lin = toLinear;

    const dome = new Float64Array(3);
    const altitude = P('u_altitude') / airScaleOf(P);
    const horizon = skyHorizonY(altitude);
    const belowHorizon = dir[1]! < horizon;
    const orbit = forceOrbital ? 1 : orbitalScatterWeight(R_E + altitude);
    if (belowHorizon && orbit < 1) {
        const horizontal = Math.hypot(dir[0]!, dir[2]!);
        const tangent = Math.sqrt(1 - horizon * horizon);
        const sdir = horizontal > 1e-6
            ? [tangent * dir[0]! / horizontal, horizon, tangent * dir[2]! / horizontal]
            : [0, horizon, tangent];
        scatter(sdir, sun, altitude, haze, false, dome);
        const shade = 1 - 0.75 * smoothstep(0, 0.3, horizon - dir[1]!);
        for (let c = 0; c < 3; c++) dome[c]! *= shade;
        if (orbit > 0) {
            const groundRay = new Float64Array(3);
            scatter(dir, sun, altitude, haze, true, groundRay);
            for (let c = 0; c < 3; c++) dome[c] = mix(dome[c]!, groundRay[c]!, orbit);
        }
    } else {
        scatter(dir, sun, altitude, haze, belowHorizon, dome, path);
    }
    const k = 0.55 * P('u_intensity');
    dome[0]! *= k; dome[1]! *= k; dome[2]! *= k;

    const night = 1 - smoothstep(-0.1, 0.12, sun[1]!);
    const up = (1 - Math.max(dir[1]!, 0)) ** 3;
    const glow = [mix(lin(0.003), lin(0.016), up) * night, mix(lin(0.006), lin(0.024), up) * night, mix(lin(0.02), lin(0.06), up) * night];
    for (let c = 0; c < 3; c++) dome[c]! += glow[c]!;
    out[0] = dome[0]!; out[1] = dome[1]!; out[2] = dome[2]!;

    const coverage = Math.max(P('u_clouds'), overcast * OVERCAST_CLOUD_COVERAGE);
    const upperCoverage = P('u_cloud2Coverage');
    if ((coverage > CLOUD_MIN_COVERAGE || upperCoverage > CLOUD_MIN_COVERAGE) && dir[1]! > 0.01) {
        const base = P('u_cloudBase'), thick = P('u_cloudThickness');
        const upperBase = P('u_cloud2Base'), upperThick = P('u_cloud2Thickness');
        // Only slabs an upward ray can reach contribute to the environment.
        const lower = cloudSlabAbove(altitude, coverage, base, thick) ? coverage : 0;
        const upper = cloudSlabAbove(altitude, upperCoverage, upperBase, upperThick) ? upperCoverage : 0;
        if (lower > CLOUD_MIN_COVERAGE || upper > CLOUD_MIN_COVERAGE) {
            const cloudNight = [lin(0.55) * 0.015 * night, lin(0.65) * 0.015 * night, lin(0.9) * 0.015 * night];
            const L = new Float64Array(3);
            const T = cloudLayer(dir, sun, dome, haze, cloudNight, overcast, {
                coverage: lower, base, thick, alt: altitude, scale: P('u_cloudScale'),
                softness: P('u_cloudSoftness'), evolve: P('u_cloudEvolve'), silver: P('u_cloudSilver'), brightness: P('u_cloudBrightness'),
                driftX: P('u_cloudDriftX'), driftZ: P('u_cloudDriftZ'), steps: Math.max(1, Math.round(input.cloudSteps ?? SKY_CLOUD_STEPS)),
                c2: { coverage: upper, base: upperBase, thick: upperThick, scale: P('u_cloud2Scale'),
                      driftX: P('u_cloud2DriftX'), driftZ: P('u_cloud2DriftZ') },
            }, L);
            for (let c = 0; c < 3; c++) out[c] = out[c]! * T + L[c]!;
            through = T;
        }
    }
    const luma = 0.2126 * out[0]! + 0.7152 * out[1]! + 0.0722 * out[2]!;
    for (let c = 0; c < 3; c++) out[c] = mix(out[c]!, luma, overcast * 0.5);
    return through;
}

/**
 * What lights the ground under this sky, as irradiance over pi (the unit an environment's coefficients and a light's colour
 * times intensity are in): the sky's own sun — the brightness its scattering is computed from, through the air at its
 * elevation and through the clouds as much as they let through on average — and the dome above, `skyAbove`.
 */
function groundIrradiance(input: SkyEnvironmentInput, skyAbove: readonly number[], cloudsThrough: number, out: Float64Array,
                         solarAltitude = input.params('u_altitude') / airScaleOf(input.params)): void {
    const P = input.params;
    const sun = input.sun;
    const sunTrans = directSunTransmission(sun, solarAltitude, P('u_haze') * (1 + clamp01(P('u_overcast')) * 2));
    // The sun the dome was scattered from, scaled as the dome is (0.55 x Brightness), over pi, onto level ground.
    const sunOverPi = SUN_I * 0.55 * P('u_intensity') / Math.PI * Math.max(sun[1]!, 0) * cloudsThrough;
    for (let c = 0; c < 3; c++) out[c] = sunOverPi * sunTrans[c]! + skyAbove[c]!;
}

function planetSkyUp(eye: SkyEnvironmentInput['eye'], P: SkyEnvironmentInput['params']): [number, number, number] | null {
    if (!eye || P('u_planetRadius') <= 0) return null;
    const x = eye.x - P('u_planetX'), y = eye.y - P('u_planetY'), z = eye.z - P('u_planetZ');
    const len = Math.hypot(x, y, z);
    if (len === 0) return null;
    return [x / len, y / len, z / len];
}

/** The camera's tangent frame, using the same rotation as the atmosphere shader. */
export function planetSkyFrame({ eye, params: P }: Pick<SkyEnvironmentInput, 'eye' | 'params'>) {
    const up = planetSkyUp(eye, P);
    if (!up) return null;
    const sine = Math.hypot(up[0], up[2]);
    const cosine = up[1];
    const ax = sine < 1e-6 ? 1 : -up[2] / sine;
    const az = sine < 1e-6 ? 0 : up[0] / sine;
    const s = sine < 1e-6 ? 0 : sine;
    const c = sine < 1e-6 ? Math.sign(cosine) : cosine;
    const toLocal = (dx: number, dy: number, dz: number): [number, number, number] => {
        const along = (ax * dx + az * dz) * (1 - c);
        return [dx * c - az * dy * s + ax * along, dy * c + (az * dx - ax * dz) * s, dz * c + ax * dy * s + az * along];
    };
    return { up, toLocal, level: s === 0 && c === 1 };
}

/** The visible sky anchors both cloud layers in world space, relative to the planet centre on a sphere. */
function skyCloudAnchor({ eye, params: P }: SkyEnvironmentInput) {
    const coverage = Math.max(P('u_clouds'), clamp01(P('u_overcast')) * OVERCAST_CLOUD_COVERAGE, P('u_cloud2Coverage'));
    if (!eye || coverage <= CLOUD_MIN_COVERAGE) return { x: 0, z: 0 };
    const position = P('u_planetRadius') > 0 ? { x: eye.x - P('u_planetX'), z: eye.z - P('u_planetZ') } : eye;
    return cloudAnchorOf(position, P);
}

/** The sky as a world-oriented equirectangular panorama of radiance, `width` by `width / 2`. */
export function skyPanorama(input: SkyEnvironmentInput, width = SKY_PANORAMA_WIDTH): Panorama {
    return withAir(input, () => airSkyPanorama(input, width));
}

function airSkyPanorama(input: SkyEnvironmentInput, width: number): Panorama {
    const frame = planetSkyFrame(input);
    const anchor = skyCloudAnchor(input);
    const values = new Map<string, number>();
    const params = (name: string): number => {
        const cached = values.get(name);
        if (cached !== undefined) return cached;
        let value = input.params(name);
        if (name === 'u_cloudDriftX' || name === 'u_cloud2DriftX') value += anchor.x;
        if (name === 'u_cloudDriftZ' || name === 'u_cloud2DriftZ') value += anchor.z;
        values.set(name, value);
        return value;
    };
    const panorama = localSkyPanorama({ ...input, sun: frame?.toLocal(...input.sun) ?? input.sun, params }, width);
    if (!frame || frame.level) return panorama;
    const { height } = panorama;
    const rgb = new Float32Array(panorama.rgb.length);
    const sample = new Float32Array(3);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const dir = panoramaDirection((x + 0.5) / width, (y + 0.5) / height);
            samplePanorama(panorama, ...frame.toLocal(...dir), sample);
            rgb.set(sample, (y * width + x) * 3);
        }
    }
    return { width, height, rgb };
}

function localSkyPanorama(input: SkyEnvironmentInput, width: number): Panorama {
    const height = Math.max(2, width >> 1);
    const altitude = input.params('u_altitude') / airScaleOf(input.params);
    const orbit = orbitalScatterWeight(R_E + altitude);
    if (orbit === 1) return orbitalSkyPanorama(input, width, height, altitude);
    const rgb = new Float32Array(width * height * 3);
    const c = new Float64Array(3);
    // Above the tangent: the sky, including descending rays that miss the ground at altitude.
    // Only upward rays contribute to the cosine-weighted light on level ground.
    const skyAbove = [0, 0, 0];
    let through = 0, throughWeight = 0;
    const cellAngle = (2 * Math.PI / width) * (Math.PI / height);
    const horizonY = skyHorizonY(altitude);
    const horizonV = Math.acos(horizonY) / Math.PI;
    const belowHorizon = Math.floor(horizonV * height + 0.5);
    const haze = input.params('u_haze') * (1 + clamp01(input.params('u_overcast')) * 2);
    for (let y = 0; y < belowHorizon; y++) {
        const v = (y + 0.5) / height;
        const path = skyRayPath(Math.cos(Math.PI * v), altitude, haze, false);
        for (let x = 0; x < width; x++) {
            const dir = panoramaDirection((x + 0.5) / width, v);
            const t = skyRadianceAndClouds(dir, input, c, path);
            const o = (y * width + x) * 3;
            rgb[o] = c[0]!; rgb[o + 1] = c[1]!; rgb[o + 2] = c[2]!;
            if (dir[1] <= 0) continue;
            const solid = cellAngle * Math.sqrt(Math.max(1 - dir[1]! * dir[1]!, 0));
            for (let k = 0; k < 3; k++) skyAbove[k]! += c[k]! * dir[1]! * solid / Math.PI;
            if (dir[1]! > 0.1) { through += t * solid; throughWeight += solid; }
        }
    }
    // Below it: the ground, lit by that sun and that sky (Ground Albedo of it given back, as a matte surface does), fading
    // into the horizon's own colour toward the horizon, as distant ground does through the haze between.
    const ground = new Float64Array(3);
    groundIrradiance(input, skyAbove, throughWeight > 0 ? through / throughWeight : 1, ground);
    const albedo = groundAlbedoOf(input);
    const horizon = new Float64Array(3);
    const groundBlend = new Float64Array(height - belowHorizon);
    for (let y = belowHorizon; y < height; y++) {
        groundBlend[y - belowHorizon] = smoothstep(0, 0.2, horizonY - Math.cos((y + 0.5) / height * Math.PI));
    }
    // A panorama column has one azimuth. Its rows below the horizon blend
    // the same horizon colour into the ground by elevation.
    const tangentPath = skyRayPath(Math.cos(Math.PI * horizonV), altitude, haze, false);
    for (let x = 0; x < width; x++) {
        const tangent = panoramaDirection((x + 0.5) / width, horizonV);
        skyRadianceAndClouds(tangent, input, horizon, tangentPath);
        for (let y = belowHorizon; y < height; y++) {
            const t = groundBlend[y - belowHorizon]!;
            const o = (y * width + x) * 3;
            for (let k = 0; k < 3; k++) rgb[o + k] = mix(horizon[k]!, albedo[k]! * ground[k]!, t);
        }
    }
    if (orbit > 0) {
        const orbital = orbitalSkyPanorama(input, width, height, altitude);
        for (let i = 0; i < rgb.length; i++) rgb[i] = mix(rgb[i]!, orbital.rgb[i]!, orbit);
    }
    return { width, height, rgb };
}

/** What the ground gives back of each channel: its Ground Albedo in its Ground Colour. */
function groundAlbedoOf(input: SkyEnvironmentInput): [number, number, number] {
    const albedo = clamp01(input.params('u_groundAlbedo')), c = input.ground ?? WHITE;
    return [clamp01(albedo * c[0]), clamp01(albedo * c[1]), clamp01(albedo * c[2])];
}

const LIMB_QUADRATURE = [
    [-Math.sqrt(3 / 5), 5 / 9], [0, 8 / 9], [Math.sqrt(3 / 5), 5 / 9],
] as const;

function orbitalSkyPanorama(input: SkyEnvironmentInput, width: number, height: number, altitude: number): Panorama {
    const rgb = new Float32Array(width * height * 3);
    const radius = R_E + altitude;
    const horizon = Math.acos(skyHorizonY(altitude)) / Math.PI;
    const air = radius > R_A ? Math.acos(-Math.sqrt((radius - R_A) * (radius + R_A)) / radius) / Math.PI : horizon;
    const ground = new Float64Array(3);
    const albedo = groundAlbedoOf(input);
    if (albedo.some((c) => c > 0)) groundIrradiance(input, [0, 0, 0], 1, ground, 0);
    const light = new Float64Array(3);
    const haze = input.params('u_haze') * (1 + clamp01(input.params('u_overcast')) * 2);
    for (let y = 0; y < height; y++) {
        const start = y / height, end = (y + 1) / height;
        const middle = (start + end) * 0.5;
        const samples: { v: number; weight: number }[] = [];
        if (end >= air && start <= horizon + 1 / height) {
            // Split at the atmospheric and solid horizons so even a subtexel
            // limb is sampled. Weight the vertical estimate by solid angle.
            const edges = air < horizon ? [air, horizon] : [horizon];
            const cuts = [start, ...edges.filter(v => v > start && v < end), end];
            for (let i = 1; i < cuts.length; i++) {
                const lo = cuts[i - 1]!, hi = cuts[i]!;
                const centre = 0.5 * (lo + hi), half = 0.5 * (hi - lo);
                for (const [abscissa, w] of LIMB_QUADRATURE) {
                    const v = centre + abscissa * half;
                    samples.push({ v, weight: w * half * Math.sin(Math.PI * v) });
                }
            }
        } else {
            samples.push({ v: middle, weight: 1 });
        }
        const total = samples.reduce((sum, sample) => sum + sample.weight, 0);
        const rays = samples.map(({ v, weight }) => ({
            v, weight: weight / total, path: skyRayPath(Math.cos(Math.PI * v), altitude, haze, v > horizon),
        }));
        for (let x = 0; x < width; x++) {
            const u = (x + 0.5) / width, index = (y * width + x) * 3;
            for (const { v, weight, path } of rays) {
                skyRadianceAndClouds(panoramaDirection(u, v), input, light, path, true);
                const lit = v > horizon ? 1 : 0;
                for (let c = 0; c < 3; c++) {
                    rgb[index + c]! += (light[c]! + lit * albedo[c]! * ground[c]! * path.transmission[c]!) * weight;
                }
            }
        }
    }
    return { width, height, rgb };
}

/** Small: the light a sky sends is smooth, and its reflection on anything but a mirror is a blur of it. */
export const SKY_PANORAMA_WIDTH = 64;
export const SKY_FACE_SIZE = 32;
export const SKY_MIP_COUNT = 3;
export const SKY_CLOUD_STEPS = 16;
export const SKY_MAX_RANGE = 8;

/** The parameters of a resolved Sky Atmosphere, its own default where the volume says nothing. */
export function skyParamsOf(effect: BlendedEffect): (name: string) => number {
    return effectParamsOf('skyAtmosphere', effect);
}

function effectParamsOf(type: string, effect: BlendedEffect): (name: string) => number {
    const def = getEffectDef(type);
    return (name) => {
        const authored = effect.uniforms.get(name);
        if (authored !== undefined) return authored;
        const uniform = def?.uniforms.find((u) => u.name === name);
        return uniform ? uniformInUnits(uniform).defaultValue : 0;
    };
}

/**
 * The horizon a Sky Atmosphere sets its sun behind: its up, the heights toward a light (dot with up) between which the disc goes down,
 * and how much the procedural sky is of what is drawn (Keep Background blends in a picture, which has no horizon of its own).
 */
export function skySunSetting(effect: BlendedEffect, eye: NonNullable<SkyEnvironmentInput['eye']>):
    { up: [number, number, number]; below: number; above: number; weight: number } {
    const P = skyParamsOf(effect);
    const up = planetSkyUp(eye, P) ?? [0, 1, 0];
    const horizon = Math.asin(skyHorizonY(P('u_altitude'), groundOf(P('u_skyGroundKm'))));
    const radius = SKY_SUN_RADIUS_DEGREES * P('u_sunSize') * 1.15 * Math.PI / 180;
    return { up: [up[0]!, up[1]!, up[2]!], below: Math.sin(horizon - radius), above: Math.sin(horizon + radius), weight: 1 - clamp01(P('u_panorama')) };
}

/**
 * On a planet (`u_planetRadius` above 0) the sky is that planet's: its ground is the planet's sphere, and it is seen from as high over it as the
 * eye is. With the Earth's ground under a small planet the sky drew its own ground just below eye level, over the real one falling away some
 * tens of degrees under it, and a camera that rose stayed at the height the effect was given, so space never came.
 */
export function applyPlanetSky(effects: Map<string, BlendedEffect>, eye: NonNullable<SkyEnvironmentInput['eye']>): void {
    const sky = effects.get('skyAtmosphere');
    if (!sky?.enabled) return;
    const P = skyParamsOf(sky);
    const radius = P('u_planetRadius');
    if (!(radius > 0)) return;
    const perKm = Math.max(P('u_unitsPerKm'), 1e-3);
    const distance = Math.hypot(eye.x - P('u_planetX'), eye.y - P('u_planetY'), eye.z - P('u_planetZ'));
    sky.uniforms.set('u_skyGroundKm', radius / perKm);
    sky.uniforms.set('u_altitude', Math.max(distance - radius, 0) / perKm);
}

/** Give effects lit by the sky's sun the same apparent horizon as the procedural sky. */
export function applySkySunHorizon(effects: Map<string, BlendedEffect>, eye: NonNullable<SkyEnvironmentInput['eye']>,
                                   clockSharesSceneSun: boolean, clockAimsPreviewFog: boolean): void {
    const fog = effects.get('heightFog');
    const shafts = effects.get('lightShafts');
    if (!fog?.enabled && !shafts?.enabled) return;
    const lit = [['lightShafts', shafts], ['heightFog', fog]] as const;
    if (shafts?.enabled) {
        shafts.uniforms.set('u_shaftSunRadius', SKY_SUN_RADIUS_DEGREES);
        shafts.uniforms.set('u_shaftOvercast', 0);
    }
    for (const [, effect] of lit) {
        if (!effect?.enabled) continue;
        effect.uniforms.set('u_skyHorizonWeight', 0);
        effect.uniforms.set('u_skyHorizonFallbackWeight', 0);
        effect.uniforms.set('u_skyHorizonAlignedWeight', 0);
    }
    const sky = effects.get('skyAtmosphere');
    if (!sky?.enabled) return;
    const P = skyParamsOf(sky);
    // The clock writes the sky's direction explicitly so the sky never draws the moon as the sun.
    // The scene key light still belongs to that sky when both share the clock.
    const skyReadsSceneSun = P('u_followSun') > 0.5;
    const skyFollowsSceneSun = skyReadsSceneSun || clockSharesSceneSun;
    const authoredSkySun = skySunOf(P, null);
    // Keep Background blends the two skies. Only the procedural sky has a known horizon.
    const setting = skySunSetting(sky, eye);
    const weight = setting.weight;
    if (weight <= 0) return;
    const up = setting.up;
    const radiusDegrees = SKY_SUN_RADIUS_DEGREES * P('u_sunSize');
    for (const [type, effect] of lit) {
        if (!effect?.enabled) continue;
        const followsSceneSun = (effect.uniforms.get('u_followSun') ?? 1) > 0.5;
        // Compare directions so headings at either end of the angle range agree.
        const authoredEffectSun = skySunOf(effectParamsOf(type, effect), null);
        const matchesAuthoredSun = authoredEffectSun.every((v, i) => Math.abs(v - authoredSkySun[i]!) <= 1e-6);
        const previewFog = effect === fog && clockAimsPreviewFog;
        const sharesSceneSun = (skyFollowsSceneSun && followsSceneSun)
            || (!skyFollowsSceneSun && !followsSceneSun && matchesAuthoredSun) || previewFog;
        // When one follows the light and one is authored, only the current
        // rendered light can tell us whether they mean the same sun.
        const compareSceneSun = !sharesSceneSun
            && ((!skyFollowsSceneSun && followsSceneSun) || (skyReadsSceneSun && !followsSceneSun));
        // Without a scene sun the sky and fog use their authored directions.
        // Shafts that follow a scene light are disabled in that case.
        const sharesFallbackSun = (matchesAuthoredSun && (effect === fog || !followsSceneSun)) || previewFog;
        if (!sharesSceneSun && !sharesFallbackSun && !compareSceneSun) continue;
        if (effect === shafts) {
            effect.uniforms.set('u_shaftSunRadius', radiusDegrees);
            effect.uniforms.set('u_shaftOvercast', skyCloudOvercast(sky.uniforms));
        }
        if (sharesSceneSun) effect.uniforms.set('u_skyHorizonWeight', weight);
        if (sharesFallbackSun) effect.uniforms.set('u_skyHorizonFallbackWeight', weight);
        if (compareSceneSun) {
            const direction = followsSceneSun ? authoredSkySun : authoredEffectSun;
            effect.uniforms.set('u_skyHorizonAlignedWeight', weight);
            effect.uniforms.set('u_skyHorizonSunX', direction[0]);
            effect.uniforms.set('u_skyHorizonSunY', direction[1]);
            effect.uniforms.set('u_skyHorizonSunZ', direction[2]);
        }
        effect.uniforms.set('u_skyUpX', up[0]);
        effect.uniforms.set('u_skyUpY', up[1]);
        effect.uniforms.set('u_skyUpZ', up[2]);
        effect.uniforms.set('u_skyHorizonMin', setting.below);
        effect.uniforms.set('u_skyHorizonMax', setting.above);
    }
}

/** The air's Rayleigh coefficients as the effect resolves them: its Air Colour (a colour param) times its Air Density. */
export function skyAirOf(effect: BlendedEffect): [number, number, number] {
    const def = getEffectDef('skyAtmosphere');
    const color = effect.colors.get('u_airColor') ?? def?.colors?.find((c) => c.name === 'u_airColor')?.defaultValue;
    return airBetaOf(color, skyParamsOf(effect)('u_airDensity'));
}

/** The haze's colour as the effect resolves it: its Haze Colour, as the shader is handed it. */
export function skyHazeOf(effect: BlendedEffect): [number, number, number] {
    const c = effect.colors.get('u_hazeColor');
    return c ? [c.r, c.g, c.b] : [1, 1, 1];
}

/** The colour the ground gives its light back in, as the effect resolves it: its Ground Colour. */
export function skyGroundOf(effect: BlendedEffect): [number, number, number] {
    const c = effect.colors.get('u_groundColor');
    return c ? [c.r, c.g, c.b] : [1, 1, 1];
}

/** Toward the sun as the effect places it: the first directional light when it follows one, else its own azimuth and elevation. */
export function skySunOf(params: (name: string) => number, light: [number, number, number] | null): [number, number, number] {
    if (params('u_followSun') > 0.5 && light) return light;
    const az = params('u_sunAzimuth') * Math.PI / 180, el = params('u_sunElevation') * Math.PI / 180;
    return [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
}

/**
 * What the sky is made from, rounded to what can be seen in its light: a key that changes only when the environment would.
 * The cloud drift is rounded coarsest — a drifting sky lights the ground the same from one second to the next.
 */
export function skyEnvironmentKey(input: SkyEnvironmentInput): string {
    const P = input.params;
    const altitude = P('u_altitude');
    const overcast = P('u_overcast');
    const lowerCoverage = Math.max(P('u_clouds'), clamp01(overcast) * OVERCAST_CLOUD_COVERAGE);
    const lowerBase = P('u_cloudBase');
    const lowerThickness = P('u_cloudThickness');
    const upperCoverage = P('u_cloud2Coverage');
    const upperBase = P('u_cloud2Base');
    const upperThickness = P('u_cloud2Thickness');
    const lowerVisible = cloudSlabAbove(altitude, lowerCoverage, lowerBase, lowerThickness);
    const upperVisible = cloudSlabAbove(altitude, upperCoverage, upperBase, upperThickness);
    const r = (v: number, step: number): number => Math.round(v / step);
    const parts = [
        r(input.sun[0], 0.004), r(input.sun[1], 0.004), r(input.sun[2], 0.004),
        r(P('u_intensity'), 0.01), r(P('u_haze'), 0.02), r(overcast, 0.01), r(altitude, 0.05), r(airScaleOf(P), 0.0001), r(P('u_skyGroundKm'), 0.01), r(P('u_groundAlbedo'), 0.01), r(P('u_groundShade'), 0.01),
        Number(input.linear), Number(lowerVisible), Number(upperVisible),
        ...(input.air ?? EARTH_AIR).map((beta) => r(beta, 0.0002)), ...(input.haze ?? WHITE).map((c) => r(c, 0.01)), ...(input.ground ?? WHITE).map((c) => r(c, 0.01)),
    ];
    if (lowerVisible || upperVisible) {
        const anchor = skyCloudAnchor(input);
        parts.push(r(P('u_cloudBrightness'), 0.02), r(P('u_cloudSilver'), 0.05), r(P('u_cloudEvolve'), 0.25));
        if (lowerVisible) {
            parts.push(r(lowerCoverage, 0.01), r(lowerBase, 0.02), r(lowerThickness, 0.02),
                r(P('u_cloudScale'), 0.02), r(P('u_cloudSoftness'), 0.01),
                r(P('u_cloudDriftX') + anchor.x, 0.5), r(P('u_cloudDriftZ') + anchor.z, 0.5));
        }
        if (upperVisible) {
            parts.push(r(upperCoverage, 0.01), r(upperBase, 0.05), r(upperThickness, 0.05), r(P('u_cloud2Scale'), 0.05),
                r(P('u_cloud2DriftX') + anchor.x, 0.5), r(P('u_cloud2DriftZ') + anchor.z, 0.5));
        }
    }
    const frame = planetSkyFrame(input);
    if (frame) parts.push(...frame.up.map((v) => r(v, 0.002)));
    return parts.join(',');
}

export interface SkyBakeLevel {
    readonly interval: number;
    readonly faceSize: number;
    readonly cloudSteps: number;
}

export const FULL_SKY_BAKE: SkyBakeLevel = { interval: 1, faceSize: SKY_FACE_SIZE, cloudSteps: SKY_CLOUD_STEPS };

/** A sky made into an environment: what the frame is handed, and the reflection atlas it holds. */
interface BakedSky {
    environment: number;
    texture: number;
}

/**
 * The sky environment the frame lights with: worked out again when the sky changes, at most once a level's `skyEnvironmentInterval` seconds, and
 * let go (the frame told it has none) when no Sky Atmosphere asks to light the scene.
 */
export class SkyEnvironment {
    private source_: string | null = null;
    private baked_: BakedSky | null = null;
    private key_ = '';
    private lastBake_ = -Infinity;
    private warned_ = false;
    private capturing_ = false;
    private requested_ = '';
    private panorama_: Panorama | null = null;
    private requestedFace_ = SKY_FACE_SIZE;

    constructor(private readonly level: () => SkyBakeLevel = () => FULL_SKY_BAKE) {}

    /** The panorama the sky's environment was last made from (radiance, Panorama's layout), or null: what a probe capture
     *  shows where it sees the sky. */
    get panorama(): Panorama | null { return this.panorama_; }

    /** The environment handle the frame is lighting with, 0 when none. */
    get environment(): number { return this.baked_?.environment ?? 0; }

    /** Whether a sky is to light the scene and has not yet: one read back from the GPU arrives frames after it is drawn. */
    get waiting(): boolean { return this.source_ !== null && this.baked_ === null; }

    update(module: ESEngineModule | null, input: SkyEnvironmentInput | null, now: number): void {
        const core = marshallingCore(module ?? nativeEngineApi());
        if (!core?.environment_create || !core.renderer_setSkyEnvironment) {
            if (input && !this.warned_) {
                this.warned_ = true;
                log.warn('postprocess', 'Sky Atmosphere cannot light the scene: this engine build has no sky environment');
            }
            return;
        }
        this.selectSource(core, input ? 'skyAtmosphere' : null);
        if (!input) return;
        const level = this.level();
        const key = `${skyEnvironmentKey(input)}|${level.faceSize}|${level.cloudSteps}`;
        if (key === this.key_) return;
        if (this.baked_ && now - this.lastBake_ < level.interval) return;
        const panorama = skyForFrame(skyPanorama({ ...input, cloudSteps: level.cloudSteps }, level.faceSize * 2), input.linear);
        const made = bakePanorama(module, core, panorama, level.faceSize, input.params('u_groundShade'));
        if (!made) return;
        this.panorama_ = panorama;
        this.adopt(core, made, key, now);
    }

    updateCaptured(module: ESEngineModule | null, type: string, now: number, still?: string): void {
        const core = marshallingCore(module ?? nativeEngineApi());
        if (!core?.postprocess_requestSkyCapture || !core.postprocess_pollSkyCapture || !core.postprocess_takeSkyCapture
            || !core.environment_create || !core.renderer_setSkyEnvironment) {
            if (!this.warned_) {
                this.warned_ = true;
                log.warn('postprocess', 'A custom sky cannot light the scene: this engine build cannot capture it');
            }
            return;
        }
        this.selectSource(core, type);
        if (this.capturing_) {
            const status = core.postprocess_pollSkyCapture();
            if (status === 0) return;
            this.capturing_ = false;
            if (status !== 1) return;
            const bytes = CUSTOM_SKY_WIDTH * CUSTOM_SKY_HEIGHT * 4;
            const pixels = withScratch(core, (alloc) => {
                const ptr = alloc(bytes);
                return core.postprocess_takeSkyCapture!(ptr, bytes) ? core.HEAPU8.slice(ptr, ptr + bytes) : null;
            });
            if (!pixels) return;
            const panorama = decodeSkyCapture(pixels, CUSTOM_SKY_WIDTH, CUSTOM_SKY_HEIGHT);
            const made = bakePanorama(module, core, panorama, this.requestedFace_);
            if (made) { this.panorama_ = panorama; this.adopt(core, made, this.requested_, now); }
            return;
        }
        const level = this.level();
        const key = still === undefined ? `custom:${type}:${level.faceSize}` : `custom:${type}:${level.faceSize}:${still}`;
        const recent = now - this.lastBake_ < level.interval;
        if (this.baked_ && key === this.key_ && (still !== undefined || recent)) return;
        if (this.baked_ && still !== undefined && recent) return;
        core.postprocess_requestSkyCapture(type, CUSTOM_SKY_WIDTH, CUSTOM_SKY_HEIGHT);
        this.capturing_ = true;
        this.requested_ = key;
        this.requestedFace_ = level.faceSize;
    }

    private adopt(core: EngineApi, made: BakedSky, key: string, now: number): void {
        core.renderer_setSkyEnvironment!(made.environment);
        this.drop(core);
        this.baked_ = made;
        this.key_ = key;
        this.lastBake_ = now;
    }

    /** Lets the environment and its atlas go and tells the frame. */
    release(module: ESEngineModule | null): void {
        const core = module ?? nativeEngineApi();
        if (core) this.selectSource(core, null);
    }

    private selectSource(core: EngineApi, source: string | null): void {
        if (source === this.source_) return;
        // A request for a pass that left the graph may never reach readback. A completed
        // readback from that pass cannot light the newly selected sky either.
        if (this.capturing_) core.postprocess_requestSkyCapture?.('', 0, 0);
        this.capturing_ = false;
        if (this.baked_) core.renderer_setSkyEnvironment?.(0);
        this.drop(core);
        this.panorama_ = null;
        this.source_ = source;
        this.key_ = '';
        this.lastBake_ = -Infinity;
    }

    private drop(core: EngineApi): void {
        if (!this.baked_) return;
        core.environment_release?.(this.baked_.environment);
        getResourceManager()?.releaseTexture(this.baked_.texture);
        this.baked_ = null;
    }
}

/** A panorama of radiance made into an environment: its nine irradiance coefficients and its prefiltered reflection. */
function bakePanorama(module: ESEngineModule | null, core: MarshallingCore, panorama: Panorama, faceSize: number, groundShade = 0): BakedSky | null {
    const irradiance = projectIrradianceSH(panorama);
    const atlas = prefilterOctahedral(panorama, faceSize, SKY_MIP_COUNT, SKY_MAX_RANGE);
    // flipY false: the atlas' rows are a layout (row 0 is mip 0), as the environment loader takes it.
    const texture = createTextureFromPixels(module, { width: atlas.width, height: atlas.height, pixels: atlas.rgba },
        TextureContent.Retained, false, { filterMode: 'linear', wrapMode: 'clamp', srgb: false });
    if (!texture) return null;
    const environment = withScratch(core, (alloc) => {
        const shPtr = alloc(27 * 4);
        core.HEAPF32.set(irradiance, shPtr >> 2);
        return core.environment_create!(shPtr, texture, faceSize, SKY_MIP_COUNT, SKY_MAX_RANGE, 1);
    });
    if (!environment) {
        getResourceManager()?.releaseTexture(texture);
        return null;
    }
    // A face turned from the sun takes less of the ground's bounce: the ground before it is in its shadow (effects.ts u_groundShade).
    if (groundShade > 0) core.environment_setGroundShade?.(environment, Math.min(Math.max(groundShade, 0), 1));
    return { environment, texture };
}
