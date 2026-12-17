// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  splatShader.ts
 * @brief The Splat built-in shader: Gaussian splats drawn as the ellipses their covariance covers on screen.
 *
 * The vertex hook takes the splat's covariance through the projection's Jacobian at its centre (in pixels, so the 0.3 pixel
 * low-pass 3DGS trains with is added there), splits the 2D covariance into its axes and pushes the vertex out along them to
 * its corner, SPLAT_EXTENT_SIGMAS deviations away. The fragment reads where it lies in those deviations from the vertex colour.
 * The light is the splat's own: it was captured with the picture, so it takes no lights of the scene. On a cloud bound to a skin
 * `es_vertexToWorld` is the splat's blend of bones, so a splat turns and stretches with the body around it.
 */
import { makeBuiltinShaderTemplate } from '../render/builtinShaders';
import { SCENE_LOG_DEPTH_GLSL } from '../render/shaderLib';
import { SPLAT_EXTENT_SIGMAS } from './splatMesh';

const EXTENT = SPLAT_EXTENT_SIGMAS.toFixed(6);

const SPLAT = `#pragma shader "Splat"
#pragma version 300 es
#pragma domain Lit
// A scale on every splat's opacity.
#pragma param u_opacity float default(1) range(0,1) ui(slider)
// A scale on every splat's size: below 1 shows the cloud as the points it is made of.
#pragma param u_splatScale float default(1) range(0,2) ui(slider)
// Blur added to every splat on screen, in square pixels: what the capture was trained with (0.3) keeps a far splat from
// thinning to a flicker smaller than a pixel.
#pragma param u_screenBlur float default(0.3) range(0,4) ui(slider)
#pragma vertexoffset
// The covariance times v: sigma the standard deviations, rho the correlations xy, xz, yz.
highp vec3 splatCovTimes(highp vec3 sigma, highp vec3 rho, highp vec3 v) {
    highp vec3 sv = sigma * v;
    return sigma * vec3(sv.x + rho.x * sv.y + rho.y * sv.z,
                        rho.x * sv.x + sv.y + rho.z * sv.z,
                        rho.y * sv.x + rho.z * sv.y + sv.z);
}

void esMaterialVertex(inout vec3 local, inout vec3 localNormal, in vec2 uv) {
    highp vec3 sigma = localNormal * u_splatScale;
    highp float yz = (floor(es_vertexColor.z * 255.0 + 0.5) * 256.0 + floor(es_vertexColor.w * 255.0 + 0.5)) / 65535.0 * 2.0 - 1.0;
    highp vec3 rho = vec3(es_vertexUv1.x, es_vertexUv1.y, yz);
    highp vec2 corner = vec2(es_vertexColor.x > 0.5 ? 1.0 : -1.0, es_vertexColor.y > 0.5 ? 1.0 : -1.0);
    // Nothing for the fragment until the splat is known to be in front of the eye.
    es_vertexColor = vec4(0.0);
    // The placement, or on a skinned cloud the blend of bones this splat follows: the covariance is carried through either.
    highp mat4 model = es_vertexToWorld;
    highp vec4 clip = u_projection * (model * vec4(local, 1.0));
    if (clip.w <= 1e-6) return;
    highp vec2 ndc = clip.xy / clip.w;
    // How the pixel the centre lands on moves as the centre moves in the splat's own space: the rows of the projection's Jacobian,
    // carried back through the placement. Exact for both projections (an orthographic one has no w row).
    highp vec3 rowX = vec3(u_projection[0][0], u_projection[1][0], u_projection[2][0]);
    highp vec3 rowY = vec3(u_projection[0][1], u_projection[1][1], u_projection[2][1]);
    highp vec3 rowW = vec3(u_projection[0][3], u_projection[1][3], u_projection[2][3]);
    highp vec3 jx = ((rowX - ndc.x * rowW) * (0.5 * u_viewport.x / clip.w)) * mat3(model);
    highp vec3 jy = ((rowY - ndc.y * rowW) * (0.5 * u_viewport.y / clip.w)) * mat3(model);
    // The covariance on screen, in square pixels.
    highp vec3 cx = splatCovTimes(sigma, rho, jx);
    highp vec3 cy = splatCovTimes(sigma, rho, jy);
    highp float a = dot(jx, cx) + u_screenBlur;
    highp float b = dot(jx, cy);
    highp float c = dot(jy, cy) + u_screenBlur;
    highp float mid = 0.5 * (a + c);
    highp float spread = sqrt(max(0.25 * (a - c) * (a - c) + b * b, 0.0));
    highp float big = mid + spread;
    highp float small = max(mid - spread, 1e-4);
    highp vec2 along = abs(b) > 1e-12 ? normalize(vec2(b, big - a)) : (a >= c ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
    highp vec2 across = vec2(-along.y, along.x);
    // Capped so one splat a hand's breadth from the eye cannot cover a screen many times over.
    highp vec2 px = corner.x * along * min(${EXTENT} * sqrt(big), 2048.0) + corner.y * across * min(${EXTENT} * sqrt(small), 2048.0);
    // The move in the splat's own space that lands on that pixel offset: the shortest, J^T (J J^T)^-1 px.
    highp float gxx = dot(jx, jx), gxy = dot(jx, jy), gyy = dot(jy, jy);
    highp float det = gxx * gyy - gxy * gxy;
    if (!(det > 0.0)) return;
    highp vec2 m = vec2(gyy * px.x - gxy * px.y, gxx * px.y - gxy * px.x) / det;
    local += jx * m.x + jy * m.y;
    es_vertexColor = vec4(corner * ${EXTENT}, 0.0, 1.0);
}
#pragma end

#pragma fragment
precision highp float;

in vec4 v_color;
in vec2 v_texCoord;

#ifdef ES_GBUFFER
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragSurface;
layout(location = 2) out vec4 fragAlbedo;
#else
out vec4 fragColor;
#endif

void main() {
    // Where the fragment lies in the splat, in standard deviations along its axes on screen.
    highp vec2 g = v_color.xy;
    highp float r2 = dot(g, g);
    if (v_color.w < 0.5 || r2 > ${(SPLAT_EXTENT_SIGMAS * SPLAT_EXTENT_SIGMAS).toFixed(6)}) discard;
    // The colour as two whole numbers, red and green and blue and opacity, a byte each.
    highp vec2 packed = floor(v_texCoord + 0.5);
    highp float red = floor(packed.x / 256.0);
    highp float blue = floor(packed.y / 256.0);
    vec3 colour = vec3(red, packed.x - red * 256.0, blue) / 255.0;
    float opacity = (packed.y - blue * 256.0) / 255.0;
    float alpha = min(0.99, opacity * u_opacity * exp(-0.5 * r2));
    if (alpha < 1.0 / 255.0) discard;
#ifdef ES_LINEAR
    colour = srgbToLinear(colour);
#endif
${SCENE_LOG_DEPTH_GLSL}
    fragColor = vec4(colour, alpha);
#ifdef ES_GBUFFER
    fragSurface = vec4(0.5, 0.5, 1.0, 0.0);
    fragAlbedo = vec4(colour, 1.0);
#endif
}
#pragma end

`;

/** @experimental */
export const SPLAT_SHADER_TEMPLATE = makeBuiltinShaderTemplate('splat', 'Splat',
    'Gaussian splats drawn as the soft ellipses their covariance covers on screen, in the light they were captured in.', SPLAT);
