// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** The edge nearest a fragment and its blend weight. Taper toward perpendicular edges. */
export const GROUND_EDGE_BAND_GLSL = `
// Preserve the authored paint at either end and soften the mixed part of a page transition.
float groundEdgeSoftness(float weight) {
    return 4.0 * weight * (1.0 - weight);
}
vec2 groundEdgeBand(vec2 grid, float cells) {
    vec2 inset = min(grid, vec2(cells) - grid);
    float nearEdge = min(inset.x, inset.y), nearCorner = max(inset.x, inset.y) - nearEdge;
    int side = inset.x < inset.y ? int(grid.x > cells * 0.5) : 2 + int(grid.y > cells * 0.5);
    float weight = (1.0 - smoothstep(0.0, 4.0, nearEdge)) * smoothstep(0.0, 4.0, nearCorner);
    return vec2(float(side), weight);
}
`;

export const GROUND_EDGE_BAND_WGSL = `
fn groundEdgeSoftness(weight : f32) -> f32 {
    return 4.0 * weight * (1.0 - weight);
}
fn groundEdgeBand(grid : vec2f, cells : f32) -> vec2f {
    let inset = min(grid, vec2f(cells) - grid);
    let nearEdge = min(inset.x, inset.y);
    let nearCorner = max(inset.x, inset.y) - nearEdge;
    let side = select(2 + select(0, 1, grid.y > cells * 0.5), select(0, 1, grid.x > cells * 0.5), inset.x < inset.y);
    let weight = (1.0 - smoothstep(0.0, 4.0, nearEdge)) * smoothstep(0.0, 4.0, nearCorner);
    return vec2f(f32(side), weight);
}
`;
