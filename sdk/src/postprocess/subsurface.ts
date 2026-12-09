// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    subsurface.ts
 * @brief   Screen-space subsurface scattering: light that enters a surface and leaves it somewhere nearby.
 * @details A surface that scatters light (skin, wax, marble, a leaf) shows the lit picture blurred along the surface, and each
 *          colour blurred by a different amount: red travels far, blue barely. This is that blur, separable (an x pass and a y
 *          pass), run on the finished picture over the pixels a material marked as scattering.
 *
 *          The mark is the scene colour's alpha: a material with `u_subsurface` above zero draws opaque pixels at 0.996 instead of 1,
 *          which is invisible on screen and survives every pass between the scene and this one (and a multisample edge average).
 *          The second pass writes alpha 1 again, so nothing downstream sees the mark. A pixel that is not marked is passed
 *          through, and a marked pixel gathers only from marked neighbours on the same surface: a depth step stops the blur, which is
 *          what keeps an ear from bleeding into the wall behind it.
 *
 *          Limits worth knowing: it blurs the lit colour, speculars included, so a sharp highlight on a scattering surface is
 *          softened with it; and the width belongs to the effect, not the material, so every scattering material in view shares it.
 */
import type { ShaderHandle } from '../render/material';
import { Material } from '../render/material';
import { SSAO_GLSL } from './sources/shared';
import { qualityUniformMax, qualityUniformParam } from './qualityParams';

export const subsurfacePasses = {
    createSubsurface(axis: 0 | 1): ShaderHandle {
        const dir = axis === 0 ? 'ivec2(1, 0)' : 'ivec2(0, 1)';
        // The last pass gives the alpha back; the first keeps the mark for the second to read.
        const outAlpha = axis === 0 ? 'c.a' : '1.0';
        const source = `#pragma shader "PP Subsurface ${axis.toFixed(0)}"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma param u_width float default(8) range(0.1,80)
#pragma param u_strength float default(1) range(0,1)
#pragma param u_color color default(1,0.45,0.25,1)
${qualityUniformParam('subsurfaceSamples')}

#pragma fragment
precision highp float;

in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;

${SSAO_GLSL}

bool scatters(float a) { return a < 0.9985 && a > 0.9; }

void main() {
    vec4 c = texture(u_texture, v_texCoord);
    if (!scatters(c.a)) { fragColor = c; return; }

    ivec2 colorSize = textureSize(u_texture, 0);
    ivec2 depthSize = textureSize(u_sceneDepth, 0);
    ivec2 pixel = screenTexel(v_texCoord, colorSize);
    ivec2 t = screenTexel(v_texCoord, depthSize);
    float d = depthAt(t, depthSize);
    if (d >= 1.0) { fragColor = c; return; }
    vec2 cuv = uvOfTexel(t, depthSize);
    vec3 P = worldFromDepth(cuv, d);
    ivec2 axis = ${dir};
    vec2 axisUv = vec2(axis);
    vec3 lateral = worldFromDepth(cuv + axisUv / vec2(depthSize), d) - P;
    float worldPerTexel = max(length(lateral) * dot(axisUv, vec2(depthSize) / vec2(colorSize)), 1e-6);
    float nearZ = sceneClipNearZ();
    bool logarithmic = u_perspectiveClipPlanes.z > 0.5;
    float nearPlane = u_perspectiveClipPlanes.x;
    float farPlane = u_perspectiveClipPlanes.y;
    bool authoredPerspective = u_camera.w > 0.5 && nearPlane > 0.0 && farPlane > nearPlane;
    float clipRatio = nearPlane / max(farPlane - nearPlane, 1e-6);
    float logSpan = log2(max(farPlane, 1e-8) / max(nearPlane, 1e-8));
    vec3 eyeToP = P - u_camera.xyz;
    vec2 clipAxis = 2.0 * axisUv / vec2(depthSize);
    vec4 inversePixel = u_inverseViewProjection * vec4(clipAxis, 0.0, 0.0);
    vec4 inverseDepth = u_inverseViewProjection[2] * (1.0 - nearZ);
    float centreW = (u_inverseViewProjection * vec4(cuv * 2.0 - 1.0, mix(nearZ, 1.0, d), 1.0)).w;
    float radius = u_width * 1.6;

    // How far the widest colour reaches in the colour target's texels.
    float reach = min(u_width / worldPerTexel, 48.0);
    if (reach < 0.75) { fragColor = vec4(c.rgb, ${outAlpha}); return; }

    // Each colour's share of the widest: the brightest of the tint reaches all the way, the others less.
    vec3 k = max(u_color.rgb / max(max(u_color.r, u_color.g), u_color.b), vec3(0.12));
    float n = clamp(floor(u_sssTaps), 1.0, float(${qualityUniformMax('subsurfaceSamples')}));
    vec3 sum = c.rgb;
    vec3 weight = vec3(1.0);
    const int MAX_TAPS = ${qualityUniformMax('subsurfaceSamples')};
    for (int i = -MAX_TAPS; i <= MAX_TAPS; ++i) {
        if (i == 0 || float(abs(i)) > n) continue;
        float x = float(i) / n;
        ivec2 tap = clamp(pixel + int(round(x * reach)) * axis, ivec2(0), colorSize - ivec2(1));
        vec4 s = texelFetch(u_texture, tap, 0);
        if (!scatters(s.a)) continue;
        ivec2 depthTexel = screenTexel(uvOfTexel(tap, colorSize), depthSize);
        float ds = depthAt(depthTexel, depthSize);
        if (ds >= 1.0) continue;
        // Reuse the centre's ray and a one-pixel displacement to compare world positions.
        // A projected tap's colour and depth both come from the same texel.
        float pixelsAcross = dot(vec2(depthTexel - t), axisUv);
        vec3 across;
        if (authoredPerspective) {
            float ratio = logarithmic ? exp2((ds - d) * logSpan) : (1.0 - d + clipRatio) / (1.0 - ds + clipRatio);
            across = lateral * (pixelsAcross * ratio) + eyeToP * (ratio - 1.0);
        } else {
            vec4 delta = inversePixel * pixelsAcross + inverseDepth * (ds - d);
            across = (delta.xyz - P * delta.w) / (centreW + delta.w);
        }
        if (dot(across, across) > radius * radius) continue;
        vec3 w = exp(-0.5 * (x * x) / (0.25 * k * k));
        sum += s.rgb * w;
        weight += w;
    }
    fragColor = vec4(mix(c.rgb, sum / weight, u_strength), ${outAlpha});
}
#pragma end

`;
        return Material.compileShader(source);
    },
};
