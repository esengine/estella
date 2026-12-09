// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** Only levels below the root can morph onto a coarser grid. */
export const LOD_MORPH_GLSL = `
float groundLodMorph(float level, float levels, float range0, float eyeDistance) {
    if (level >= levels - 1.0) return 0.0;
    float range = range0 * exp2(level);
    return clamp((eyeDistance - range * 0.7) / (range * 0.3), 0.0, 1.0);
}
vec2 groundLodGrid(vec2 grid, vec2 direction, float amount) {
    return grid + fract(grid * 0.5) * (2.0 * amount) * direction;
}
`;

export const LOD_MORPH_WGSL = `
fn groundLodMorph(level : f32, levels : f32, range0 : f32, eyeDistance : f32) -> f32 {
    if (level >= levels - 1.0) { return 0.0; }
    let range = range0 * exp2(level);
    return clamp((eyeDistance - range * 0.7) / (range * 0.3), 0.0, 1.0);
}
fn groundLodGrid(grid : vec2f, direction : vec2f, amount : f32) -> vec2f {
    return grid + fract(grid * 0.5) * (2.0 * amount) * direction;
}
`;
