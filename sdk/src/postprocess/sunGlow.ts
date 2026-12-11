// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** Integrate unresolved aureoles across the pixel so their energy does not depend on subpixel alignment. */
export const SUN_GLOW_GLSL = `float sunGlowIntegral(float offset, float width) {
    float low = offset - 0.5, high = offset + 0.5;
    // Integrate the two sides of exp(-abs(x) / width) without a positive exponent.
    return width * (exp(-max(low, 0.0) / width) - exp(-max(high, 0.0) / width)
                  + exp(min(high, 0.0) / width) - exp(min(low, 0.0) / width));
}
float sunGlowLobe(float radii, float reach, vec2 offset, float radiusPixels) {
    float point = exp(-radii / reach);
    float width = radiusPixels * reach;
    if (width <= 0.0 || width >= 1.5) return point;
    // The separable exponential has integral 4*w*w, the radial one 2*pi*width*width.
    // Match their energy for subpixel filtering, then return to the radial shape as it resolves.
    float w = max(width * 1.2533141373, 1e-7);
    float integrated = sunGlowIntegral(offset.x, w) * sunGlowIntegral(offset.y, w);
    return mix(integrated, point, smoothstep(0.75, 1.5, width));
}
float sunGlowAureole(float radii, vec2 offset, float radiusPixels) {
    return 0.05 * sunGlowLobe(radii, 3.0, offset, radiusPixels)
         + 0.006 * sunGlowLobe(radii, 24.0, offset, radiusPixels);
}`;
