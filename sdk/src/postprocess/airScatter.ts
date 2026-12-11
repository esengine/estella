// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    airScatter.ts
 * @brief   How the sky's air scatters light (Rayleigh), from its Air Colour and Air Density: one rule for the shader and the CPU sky.
 */

/** The Earth's Rayleigh coefficient for blue light, per kilometre: an Air Colour channel of 1 scatters this much at Air Density 1. */
export const AIR_BLUE = 0.0331;

/** The Earth's air as an Air Colour: its coefficients (0.0058, 0.0135, 0.0331 per km) over the blue one. */
export const AIR_COLOR_EARTH: readonly [number, number, number] = [0.0058 / AIR_BLUE, 0.0135 / AIR_BLUE, 1];

/** The Rayleigh coefficients per kilometre an Air Colour and an Air Density give: what the effect's shader works out as `airBeta()`. */
export function airBetaOf(color: Readonly<{ r: number; g: number; b: number }> | undefined, density: number): [number, number, number] {
    const c = color ?? { r: AIR_COLOR_EARTH[0], g: AIR_COLOR_EARTH[1], b: AIR_COLOR_EARTH[2] };
    const k = AIR_BLUE * Math.max(density, 0);
    return [Math.max(c.r, 0) * k, Math.max(c.g, 0) * k, Math.max(c.b, 0) * k];
}

/** The same rule in the shader: the colour's channels are linear values as written, not a colour to convert. */
export const AIR_BETA_GLSL = `vec3 airBeta() {
    return max(u_airColor.rgb, vec3(0.0)) * (${AIR_BLUE} * max(u_airDensity, 0.0));
}`;
