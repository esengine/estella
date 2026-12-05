// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

// The first row of an area image is at the least world Z. Flip both V and its gradients.
export const AREA_MAP_GLSL = `
struct AreaMapProjection { vec2 uv; vec2 dx; vec2 dy; bool inside; };
AreaMapProjection projectAreaMap(vec2 position, vec2 dx, vec2 dy, vec4 bounds) {
    vec2 size = max(bounds.zw, vec2(1e-4));
    vec2 over = (position - bounds.xy) / size;
    bool inside = all(greaterThanEqual(over, vec2(0.0))) && all(lessThanEqual(over, vec2(1.0)));
    return AreaMapProjection(vec2(over.x, 1.0 - over.y), vec2(dx.x, -dx.y) / size, vec2(dy.x, -dy.y) / size, inside);
}
`;

export const AREA_MAP_WGSL = `
struct AreaMapProjection { uv : vec2f, dx : vec2f, dy : vec2f, inside : bool };
fn projectAreaMap(position : vec2f, dx : vec2f, dy : vec2f, bounds : vec4f) -> AreaMapProjection {
    let size = max(bounds.zw, vec2f(1e-4));
    let over = (position - bounds.xy) / size;
    let inside = all(over >= vec2f(0.0)) && all(over <= vec2f(1.0));
    return AreaMapProjection(vec2f(over.x, 1.0 - over.y), vec2f(dx.x, -dx.y) / size, vec2f(dy.x, -dy.y) / size, inside);
}
`;
