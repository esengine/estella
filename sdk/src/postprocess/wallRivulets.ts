// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { periodicRenderPhase } from '../render/renderOrigin';
import { PERIODIC_NOISE2D_CELLS } from '../render/shaderLib';
import type { Vec3 } from '../types';

const HEIGHT_METRES = 256;
const SECOND_SPACING = 1.7;
const PHASE_X = 'u_rivuletPhaseX';

export const RIVULET_PHASE_PARAMS = [PHASE_X, 'u_rivuletPhaseZ', 'u_rivuletPhaseX2', 'u_rivuletPhaseZ2', 'u_rivuletPhaseY']
    .map(name => `#pragma param ${name} float default(0) ui(hidden)`).join('\n');

export const RIVULET_PHASE_UNIFORM = PHASE_X;

/** Use the same float32 cell sizes as the shader when reducing the world origin. */
export function rivuletOriginUniforms({ x, y, z }: Vec3, metre: number, spacing: number): [string, number][] {
    const unit = Math.fround(metre);
    const cell = Math.fround(unit * Math.fround(spacing));
    const second = Math.fround(cell * Math.fround(SECOND_SPACING));
    if (cell <= 0 || second <= 0 || !Number.isFinite(second)) return [];
    return [
        [PHASE_X, periodicRenderPhase(x, cell, PERIODIC_NOISE2D_CELLS)],
        ['u_rivuletPhaseZ', periodicRenderPhase(z, cell, PERIODIC_NOISE2D_CELLS)],
        ['u_rivuletPhaseX2', periodicRenderPhase(x, second, PERIODIC_NOISE2D_CELLS)],
        ['u_rivuletPhaseZ2', periodicRenderPhase(z, second, PERIODIC_NOISE2D_CELLS)],
        ['u_rivuletPhaseY', periodicRenderPhase(y, unit, HEIGHT_METRES)],
    ];
}

export const RIVULET_GLSL = `
// Columns run to thousands. A sine hash takes the sine of a large number there, and a float hash grows its rounding, so GPUs
// disagreed on which columns run; an integer hash of the column is the same bits on every GPU.
float rivuletHash(float column, uint salt) {
    highp uint h = uint(int(column) + 8192) * 2654435769u + salt * 2246822519u;
    h = (h ^ (h >> 16u)) * 2246822507u;
    h = (h ^ (h >> 13u)) * 3266489909u;
    h = h ^ (h >> 16u);
    return float(h >> 8u) * (1.0 / 16777216.0);
}
// Vertical oscillations complete a whole number of turns per repeat, so wrapping the height introduces no seam.
float rivuletTurns(float frequency) {
    return floor(frequency * ${HEIGHT_METRES}.0 + 0.5);
}
// Each column holds a wandering line of water with downhill-moving gaps and wider beads at their feet.
// Returns coverage, the normal tilt across the runoff, and how much of its width the pixel resolves.
vec3 wallRivuletLayer(float u, float heightPhase, float time, float pixel, float spacing, float width, float seed) {
    const float period = ${PERIODIC_NOISE2D_CELLS}.0;
    const float tau = 6.2831853;
    float column = mod(floor(u) + 0.5 * period, period) - 0.5 * period;
    uint salt = seed > 0.0 ? 4u : 1u;
    float h1 = rivuletHash(column, salt), h2 = rivuletHash(column, salt + 1u), h3 = rivuletHash(column, salt + 2u);
    float runs = step(0.3, h1);
    float slow = fract(heightPhase * rivuletTurns((1.5 + 4.0 * h3) / tau) + h2);
    float fast = fract(heightPhase * rivuletTurns((9.0 + 9.0 * h1) / tau) + h3);
    float centre = 0.5 + 0.3 * (h2 - 0.5) + 0.16 * sin(tau * slow) + 0.07 * sin(tau * fast);
    float x = (fract(u) - centre) * spacing;
    float frequency = rivuletTurns(1.0 / (0.25 + 0.75 * h1));
    float fall = time * u_rivuletSpeed * (0.6 + 0.8 * h2) / ${HEIGHT_METRES}.0;
    float f = fract((heightPhase + fall) * frequency + 9.7 * h3);
    float length_ = smoothstep(0.0, 0.04, f) * (1.0 - smoothstep(0.7, 0.8, f));
    float bead = 1.0 + 0.8 * (1.0 - smoothstep(0.0, 0.08, f));
    float half_ = 0.5 * width * (0.6 + 0.8 * h3) * bead;
    float across = x / max(half_, 1e-4);
    float profile = clamp(1.0 - across * across, 0.0, 1.0);
    float cover = runs * length_ * smoothstep(0.0, 0.3, profile);
    float tilt = runs * length_ * clamp(-across, -1.0, 1.0) * step(abs(across), 1.0);
    float resolved = clamp(2.0 * half_ / max(pixel, 1e-4), 0.0, 1.0);
    float average = 0.7 * 0.76 * min(1.3 * 2.0 * half_ / spacing, 1.0);
    return vec3(mix(average, cover, resolved), tilt * resolved, resolved);
}

vec3 wallRivuletAxis(float position, vec2 phases, float heightPhase, float time, float pixel, float spacing, float width, float tangent) {
    float second = spacing * ${SECOND_SPACING};
    // Projection shortens both the width and the pixel footprint across the wall.
    pixel *= abs(tangent);
    width *= abs(tangent);
    vec3 a = wallRivuletLayer(position / spacing + phases.x, heightPhase, time, pixel, spacing, width, 0.0);
    vec3 b = wallRivuletLayer(position / second + phases.y + 0.37, heightPhase, time, pixel, second, width, 0.37);
    vec3 runoff = a.x >= b.x ? a : b;
    runoff.y *= sign(tangent);
    return runoff;
}

vec3 wallRivulets(vec3 P, vec3 T, float time, float pixel) {
    float spacing = u_rivuletSpacing * u_metre;
    float width = u_rivuletWidth * u_metre;
    if (pixel > 20.0 * width) return vec3(0.7 * 0.76 * min(1.3 * width / spacing, 1.0), 0.0, 0.0);
    float y = fract((P.y / u_metre + u_rivuletPhaseY) / ${HEIGHT_METRES}.0);
    // Fixed world axes let the CPU supply precise phases. Fade in the second projection on diagonal walls.
    float blend = smoothstep(-0.2, 0.2, abs(T.z) - abs(T.x));
    vec3 x = vec3(0.0), z = vec3(0.0);
    if (blend < 1.0) x = wallRivuletAxis(P.x, vec2(u_rivuletPhaseX, u_rivuletPhaseX2), y, time, pixel, spacing, width, T.x);
    if (blend > 0.0) z = wallRivuletAxis(P.z, vec2(u_rivuletPhaseZ, u_rivuletPhaseZ2), y, time, pixel, spacing, width, T.z);
    // Take the stronger stream so averaging two maps cannot dilute a visible stream into the wet film.
    x *= min(2.0 * (1.0 - blend), 1.0);
    z *= min(2.0 * blend, 1.0);
    return x.x >= z.x ? x : z;
}
`;
