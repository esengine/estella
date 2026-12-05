// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

const PEAK_HEIGHT = 25;
const HALF_THICKNESS = 15;
const LOWER_HEIGHT = PEAK_HEIGHT - HALF_THICKNESS;
const UPPER_HEIGHT = PEAK_HEIGHT + HALF_THICKNESS;
export const BETA_O = [0.00065, 0.001881, 0.000085] as const;

export function ozoneDensity(height: number): number {
    return Math.max(0, 1 - Math.abs(height - PEAK_HEIGHT) / HALF_THICKNESS);
}

function ozoneBand(radius: number, closestSquared: number, start: number, end: number): number {
    if (end <= start) return 0;
    // Density is linear in radius within the band. The RMS radius closely approximates the mean
    // radius because each band is only 15 km thick, and needs just one square root.
    const meanSquared = (start * start + start * end + end * end) / 3;
    return (end - start) * ozoneDensity(Math.sqrt(closestSquared + meanSquared) - radius);
}

/** Absorption along an unobstructed ray, measured from the line's closest approach to the planet. */
export function ozoneDepth(radius: number, radiusSquared: number, along: number): number {
    const closestSquared = radiusSquared - along * along;
    const lower = Math.sqrt(Math.max((radius + LOWER_HEIGHT) ** 2 - closestSquared, 0));
    const peak = Math.sqrt(Math.max((radius + PEAK_HEIGHT) ** 2 - closestSquared, 0));
    const upper = Math.sqrt(Math.max((radius + UPPER_HEIGHT) ** 2 - closestSquared, 0));
    let depth = ozoneBand(radius, closestSquared, Math.max(along, lower), peak)
        + ozoneBand(radius, closestSquared, Math.max(along, peak), upper);
    if (along < 0) {
        // A descending ray also passes through the near side of the layer.
        depth += ozoneBand(radius, closestSquared, lower, Math.min(-along, peak))
            + ozoneBand(radius, closestSquared, peak, Math.min(-along, upper));
    }
    return depth;
}

/** The same layer and ray integral used by live sky rendering. */
export const SKY_OZONE_GLSL = `const vec3 BETA_O = vec3(${BETA_O.join(', ')});
float ozoneDensity(float height) {
    return max(0.0, 1.0 - abs(height - ${PEAK_HEIGHT}.0) / ${HALF_THICKNESS}.0);
}
float ozoneBand(float closestSquared, float start, float end) {
    if (end <= start) return 0.0;
    float meanSquared = (start * start + start * end + end * end) / 3.0;
    return (end - start) * ozoneDensity(sqrt(closestSquared + meanSquared) - R_E);
}
float ozoneDepth(float radiusSquared, float along) {
    float closestSquared = radiusSquared - along * along;
    const vec3 radii = vec3(R_E + ${LOWER_HEIGHT}.0, R_E + ${PEAK_HEIGHT}.0, R_E + ${UPPER_HEIGHT}.0);
    vec3 cuts = sqrt(max(radii * radii - closestSquared, vec3(0.0)));
    float depth = ozoneBand(closestSquared, max(along, cuts.x), cuts.y)
                + ozoneBand(closestSquared, max(along, cuts.y), cuts.z);
    if (along < 0.0) {
        depth += ozoneBand(closestSquared, cuts.x, min(-along, cuts.y))
               + ozoneBand(closestSquared, cuts.y, min(-along, cuts.z));
    }
    return depth;
}`;
