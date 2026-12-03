// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

// Page heights occupy two bytes of a texel. Decode each corner before blending so the
// texture unit's filtering precision cannot change the reconstructed height.
// Vertices on the page grid usually land exactly at a texel centre.
export const PAGE_HEIGHT_GLSL = `float samplePageHeight(vec2 texel) {
    vec2 f = texel - 0.5;
    ivec2 i = ivec2(floor(f));
    vec2 t = f - vec2(i);
    vec2 a = texelFetch(u_heightPages, i, 0).rg;
    if (all(equal(t, vec2(0.0)))) return (a.r * 65280.0 + a.g * 255.0) / 65535.0;
    vec2 b = texelFetch(u_heightPages, i + ivec2(1, 0), 0).rg;
    vec2 c = texelFetch(u_heightPages, i + ivec2(0, 1), 0).rg;
    vec2 d = texelFetch(u_heightPages, i + ivec2(1, 1), 0).rg;
    vec4 hs = vec4(a.r * 65280.0 + a.g * 255.0, b.r * 65280.0 + b.g * 255.0, c.r * 65280.0 + c.g * 255.0, d.r * 65280.0 + d.g * 255.0) / 65535.0;
    return mix(mix(hs.x, hs.y, t.x), mix(hs.z, hs.w, t.x), t.y);
}`;

export const PAGE_HEIGHT_WGSL = `fn samplePageHeight(texel : vec2f) -> f32 {
    let f = texel - vec2f(0.5);
    let i = vec2i(floor(f));
    let t = f - vec2f(i);
    let a = textureLoad(u_heightPages, i, 0).rg;
    if (all(t == vec2f(0.0))) { return (a.r * 65280.0 + a.g * 255.0) / 65535.0; }
    let b = textureLoad(u_heightPages, i + vec2i(1, 0), 0).rg;
    let c = textureLoad(u_heightPages, i + vec2i(0, 1), 0).rg;
    let d = textureLoad(u_heightPages, i + vec2i(1, 1), 0).rg;
    let hs = vec4f(a.r * 65280.0 + a.g * 255.0, b.r * 65280.0 + b.g * 255.0, c.r * 65280.0 + c.g * 255.0, d.r * 65280.0 + d.g * 255.0) / 65535.0;
    return mix(mix(hs.x, hs.y, t.x), mix(hs.z, hs.w, t.x), t.y);
}`;
