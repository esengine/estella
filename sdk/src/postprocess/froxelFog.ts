// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { ShaderHandle } from '../render/material';
import { Material } from '../render/material';
import { qualityUniformMax, qualityUniformParam } from './qualityParams';
import { FOG_RAY_SPAN_GLSL, FOG_ORTHO_OFFSET_GLSL, FOG_OPACITY_GLSL, RAY_START_GLSL, SKY_FOG_LAYERS_GLSL, SKY_FOG_LAYERS_PARAMS, VIEW_RAY_DIRECTION_GLSL } from './sources/shared';

const PARAMS = `#pragma param u_density float default(0.0015) range(0,0.02)
#pragma param u_intensity float default(1) range(0,16)
#pragma param u_anisotropy float default(0.4) range(-0.9,0.9)
#pragma param u_near float default(100) range(1,100000)
#pragma param u_far float default(3000) range(10,1000000)
#pragma param u_blend float default(0.1) range(0.02,1)
${qualityUniformParam('froxelFogSlices')}`;

const GRID = `const int COLUMNS = 8;
const int SLICES_MAX = ${qualityUniformMax('froxelFogSlices')};
int sliceCount() { return clamp(int(u_slices + 0.5), COLUMNS, SLICES_MAX); }
ivec2 cellsOf(ivec2 atlas) { return max(atlas / ivec2(COLUMNS, (sliceCount() + COLUMNS - 1) / COLUMNS), ivec2(1)); }
float boundary(int i) { return i <= 0 ? 0.0 : u_near * pow(max(u_far, u_near * 1.01) / u_near, float(i) / float(sliceCount())); }
float sliceCentre(int i) { return 0.5 * (boundary(i) + boundary(i + 1)); }
float coordinate(float d) {
    float first = boundary(1);
    return d <= first ? d / first : log(d / u_near) / log(max(u_far, u_near * 1.01) / u_near) * float(sliceCount());
}
${FOG_OPACITY_GLSL}
ivec2 sliceTexel(int slice, ivec2 cell, ivec2 cells) { return ivec2(slice % COLUMNS, slice / COLUMNS) * cells + cell; }`;

const RADIANCE_STORAGE = `// Use alpha for a shared power-of-two exponent.
// Ordinary values stay as-is. Decode bright values before blending or summing.
vec4 storeRadiance(vec3 radiance) {
    float peak = max(radiance.r, max(radiance.g, radiance.b));
    float exponent = peak > 65504.0 ? ceil(log2(peak / 32768.0)) : 0.0;
    return vec4(radiance * exp2(-exponent), exponent);
}
vec3 readRadiance(vec4 encoded) {
    return encoded.rgb * exp2(encoded.a);
}`;

const header = (name: string, extra = ''): string => `#pragma shader "${name}"
#pragma version 300 es
#pragma domain PostProcess
#pragma highprecision
${PARAMS}
${extra}
#pragma fragment
precision highp float;
precision highp int;
in vec2 v_texCoord;
uniform highp sampler2D u_texture;
out vec4 fragColor;
${GRID}
${RADIANCE_STORAGE}`;

export const froxelFogPasses = {
    createLight(): ShaderHandle {
        return Material.compileShader(`${header('PP Froxel Light', `#pragma lights
#pragma param u_passSize color default(1,1,0,0)`)}
${RAY_START_GLSL}
${VIEW_RAY_DIRECTION_GLSL}
${FOG_ORTHO_OFFSET_GLSL}

float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }

float falloff(float dist, float reach, vec4 fo) {
    float ramp = clamp((reach - dist) / max(reach - fo.x, 1e-4), 0.0, 1.0);
    float shaped = pow(ramp, max(fo.y, 1e-3));
    float metres = dist / max(-fo.y, 1e-4);
    float q = dist / max(reach, 1e-4);
    float w = clamp(1.0 - q * q * q * q, 0.0, 1.0);
    return fo.y < 0.0 ? w * w / max(metres * metres, 0.01) : shaped;
}

vec3 scattered(vec4 posDir, vec4 color, vec4 spot, vec4 shadow, vec4 shadowMap, vec4 fo, vec3 eye, vec3 span, vec3 dir, bool shadowed) {
    if (color.a <= 0.0 || (posDir.z > 0.5 && posDir.z < 1.5)) return vec3(0.0);
    // Subtract the eye before the short ray offset so the phase angle and
    // falloff survive even when a froxel is smaller than a world-space ULP. The clamp keeps a
    // compiler that may regroup the sum (Metal) from adding the eye and the span first.
    vec3 toL = clamp(vec3(posDir.x, posDir.y, shadow.z) - eye, -1e30, 1e30) - span;
    float dist = length(toL);
    float atten = falloff(dist, max(posDir.w, 1e-4), fo);
    if (atten <= 0.0) return vec3(0.0);
    vec3 L = toL / max(dist, 1e-4);
    if (posDir.z > 1.5) {
        vec3 axis = normalize(vec3(spot.x, spot.y, shadow.w));
        atten *= smoothstep(spot.w, spot.z, dot(axis, -L));
        if (atten <= 0.0) return vec3(0.0);
    }
    int count = int(mod(shadowMap.y, 8.0));
    if (shadowed && count > 0 && fo.z > 0.0)
        atten *= mix(1.0, sunVisibilityInMedium(eye + span, int(shadowMap.x), count), fo.z);
    float g = u_anisotropy;
    float phase = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * dot(dir, L), 1e-3), 1.5);
    return color.rgb * (color.a * atten * phase);
}

void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 cells = cellsOf(ivec2(u_passSize.xy + 0.5));
    ivec2 tile = p / cells;
    int slice = tile.x + tile.y * COLUMNS;
    if (tile.x >= COLUMNS || slice >= sliceCount()) {
        fragColor = vec4(0.0);
        return;
    }
    ivec2 cell = p - tile * cells;
    float a = boundary(slice);
    float b = boundary(slice + 1);
    vec3 offset = vec3(0.5);
    if (u_blend < 1.0) {
        float frame = mod(floor(u_time.x * 60.0 + 0.5), 1024.0);
        vec3 seed = vec3(float(cell.x), float(cell.y), float(slice));
        offset = fract(vec3(hash(seed), hash(seed.zxy), hash(seed.yzx)) + frame * vec3(0.8191725, 0.6710436, 0.5497005));
    }
    vec2 uv = (vec2(cell) + offset.xy) / vec2(cells);
    vec3 dir = esViewRayDirection(uv);
    vec3 eye = viewRayOrigin(vec2(0.5));
    vec3 span = dir * mix(a, b, offset.z);
    if (u_camera.w <= 0.5) span += fogOrthoOffset(uv * 2.0 - 1.0);
    vec3 light = vec3(0.0);
    for (int i = 0; i < 16; ++i) {
        light += scattered(u_lights[i].posDir, u_lights[i].color, u_lights[i].spot, u_lights[i].shadow,
            u_lights[i].shadowMap, u_lights[i].falloff, eye, span, dir, true);
    }
    int tiled = int(u_tileInfo.x);
    if (tiled > 0) {
        // The froxel lies on the ray through uv, so uv is its screen position: projecting eye + span
        // back would lose the tile far from the world origin.
        vec2 ndc = uv * 2.0 - 1.0;
        ivec2 grid = ivec2(int(u_tileInfo.y), int(u_tileInfo.z));
        ivec2 t = clamp(ivec2(floor((ndc * 0.5 + 0.5) * vec2(grid))), ivec2(0), grid - ivec2(1));
        uvec4 mask = u_tileMask[t.y * grid.x + t.x];
        for (int k = 0; k < tiled; ++k) {
            uint bits = k < 32 ? mask.x : (k < 64 ? mask.y : mask.z);
            if ((bits & (1u << uint(k & 31))) == 0u) continue;
            light += scattered(u_tiledLights[k].posDir, u_tiledLights[k].color, u_tiledLights[k].spot, u_tiledLights[k].shadow,
                u_tiledLights[k].shadowMap, u_tiledLights[k].falloff, eye, span, dir, false);
        }
    }
    fragColor = storeRadiance(light);
}
#pragma end
`);
    },

    createResolve(): ShaderHandle {
        return Material.compileShader(`${header('PP Froxel Resolve', `#pragma param u_passSize color default(1,1,0,0)
#pragma param u_historyValid float default(0) range(0,1)
#pragma param u_froxelHistoryReset float default(0) ui(hidden)
#pragma param u_feedback texture default(black)
#pragma param u_prevViewProjection0 color default(1,0,0,0)
#pragma param u_prevViewProjection1 color default(0,1,0,0)
#pragma param u_prevViewProjection2 color default(0,0,1,0)
#pragma param u_prevViewProjection3 color default(0,0,0,1)`)}
${RAY_START_GLSL}
${VIEW_RAY_DIRECTION_GLSL}
${FOG_ORTHO_OFFSET_GLSL}

vec3 heldSlice(int slice, vec2 uv, ivec2 cells) {
    vec2 c = clamp(uv * vec2(cells) - 0.5, vec2(0.0), vec2(cells) - 1.0);
    ivec2 lo = ivec2(floor(c));
    ivec2 hi = min(lo + 1, cells - 1);
    vec2 f = c - vec2(lo);
    int k = clamp(slice, 0, sliceCount() - 1);
    vec3 a = readRadiance(texelFetch(u_feedback, sliceTexel(k, lo, cells), 0));
    vec3 b = readRadiance(texelFetch(u_feedback, sliceTexel(k, ivec2(hi.x, lo.y), cells), 0));
    vec3 d = readRadiance(texelFetch(u_feedback, sliceTexel(k, ivec2(lo.x, hi.y), cells), 0));
    vec3 e = readRadiance(texelFetch(u_feedback, sliceTexel(k, hi, cells), 0));
    return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

bool history(ivec2 pixel, vec2 centreUv, int layer, ivec2 cells, out vec3 held) {
    held = vec3(0.0);
    if (u_historyValid < 0.5 || u_froxelHistoryReset > 0.5) return false;
    mat4 m = mat4(u_prevViewProjection0, u_prevViewProjection1, u_prevViewProjection2, u_prevViewProjection3);
    // History stores engine clip depth (-1..1). Match the uploaded matrix
    // before taking a difference, including the WebGPU depth remap.
    if (sceneClipNearZ() == 0.0) {
        for (int i = 0; i < 4; ++i) m[i].z = (m[i].z + m[i].w) * 0.5;
    }
    // The froxel grid is unchanged. Its centre maps to the same texel, even
    // when the spacing between representable world positions spans many cells.
    if (all(equal(m[0], u_projection[0])) && all(equal(m[1], u_projection[1]))
        && all(equal(m[2], u_projection[2])) && all(equal(m[3], u_projection[3]))) {
        held = readRadiance(texelFetch(u_feedback, pixel, 0));
        return true;
    }
    vec3 rw = vec3(m[0][3], m[1][3], m[2][3]);
    bool ortho = dot(rw, rw) == 0.0;
    if (ortho != (u_camera.w <= 0.5)) return false;
    // Project the eye and the short ray separately. The perspective eye has
    // zero clip x, y and w. An orthographic ray starts at the screen centre.
    vec3 origin = viewRayOrigin(vec2(0.5));
    vec3 span = esViewRayDirection(centreUv) * sliceCentre(layer);
    vec4 base = vec4(0.0);
    if (ortho) {
        span += fogOrthoOffset(centreUv * 2.0 - 1.0);
        base.w = 1.0;
    }
    // The clamp keeps a compiler that may regroup (Metal) from folding this into m * (origin + span), which drops the span.
    vec4 moved = clamp((m - u_projection) * vec4(origin, 1.0), -1e30, 1e30);
    vec4 clip = base + moved + m * vec4(span, 0.0);
    if (clip.w <= 1e-4) return false;
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return false;
    vec3 rx = vec3(m[0][0], m[1][0], m[2][0]);
    vec3 ry = vec3(m[0][1], m[1][1], m[2][1]);
    float depth;
    if (ortho) {
        // Only the change from the centre plane enters clip.z, independent of clip range.
        vec3 rz = vec3(m[0][2], m[1][2], m[2][2]);
        float scale = length(rz);
        if (scale == 0.0 || clip.z < 0.0) return false;
        depth = clip.z / scale;
    } else {
        float det = dot(rx, cross(ry, rw));
        if (abs(det) < 1e-12) return false;
        // Solve directly for the displacement from the previous eye.
        vec3 ray = (clip.x * cross(ry, rw) + clip.y * cross(rw, rx) + clip.w * cross(rx, ry)) / det;
        depth = length(ray);
    }
    int last = sliceCount() - 1;
    if (depth > boundary(last + 1)) return false;
    int slice = min(int(coordinate(depth)), last);
    // The atlas remembers light at slice centres in world distance.
    // The first interval starts at the eye, so it is wider than its log-spaced neighbour.
    int lo = max(slice - (depth < sliceCentre(slice) ? 1 : 0), 0);
    int hi = min(lo + 1, last);
    float start = sliceCentre(lo);
    float end = sliceCentre(hi);
    float weight = clamp((depth - start) / max(end - start, 1e-6), 0.0, 1.0);
    held = mix(heldSlice(lo, uv, cells), heldSlice(hi, uv, cells), weight);
    return true;
}

void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 cells = cellsOf(ivec2(u_passSize.xy + 0.5));
    ivec2 tile = p / cells;
    int slice = tile.x + tile.y * COLUMNS;
    if (tile.x >= COLUMNS || slice >= sliceCount()) {
        fragColor = vec4(0.0);
        return;
    }
    ivec2 cell = p - tile * cells;
    vec3 current = readRadiance(texelFetch(u_texture, p, 0));
    vec3 lo = current;
    vec3 hi = current;
    for (int n = 0; n < 6; ++n) {
        ivec3 step = n < 2 ? ivec3(n * 2 - 1, 0, 0) : (n < 4 ? ivec3(0, n * 2 - 5, 0) : ivec3(0, 0, n * 2 - 9));
        ivec2 c = clamp(cell + step.xy, ivec2(0), cells - 1);
        int k = clamp(slice + step.z, 0, sliceCount() - 1);
        vec3 v = readRadiance(texelFetch(u_texture, sliceTexel(k, c, cells), 0));
        lo = min(lo, v);
        hi = max(hi, v);
    }
    vec3 light = current;
    vec3 held;
    vec2 centreUv = (vec2(cell) + 0.5) / vec2(cells);
    if (u_blend < 1.0 && history(p, centreUv, slice, cells, held)) {
        vec3 room = (hi - lo) * 0.25;
        light = mix(clamp(held, max(lo - room, vec3(0.0)), hi + room), current, u_blend);
    }
    fragColor = storeRadiance(light);
}
#pragma end
`);
    },

    createSumNear(): ShaderHandle {
        return Material.compileShader(`${header('PP Froxel Sum Near')}
void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 cells = cellsOf(textureSize(u_texture, 0));
    ivec2 tile = p / cells;
    int slice = tile.x + tile.y * COLUMNS;
    if (tile.x >= COLUMNS || slice >= sliceCount()) {
        fragColor = vec4(0.0);
        return;
    }
    ivec2 cell = p - tile * cells;
    vec3 light = vec3(0.0);
    float through = 1.0;
    int first = (slice / COLUMNS) * COLUMNS;
    for (int k = 0; k < COLUMNS; ++k) {
        if (first + k > slice) break;
        vec3 radiance = readRadiance(texelFetch(u_texture, sliceTexel(first + k, cell, cells), 0));
        float tau = u_density * (boundary(first + k + 1) - boundary(first + k));
        float transmission = exp(-tau);
        light += through * radiance * fogOpacity(tau, transmission);
        through *= transmission;
    }
    fragColor = storeRadiance(light);
}
#pragma end
`);
    },

    createSumFar(): ShaderHandle {
        return Material.compileShader(`${header('PP Froxel Sum Far')}
void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 cells = cellsOf(textureSize(u_texture, 0));
    ivec2 tile = p / cells;
    int slice = tile.x + tile.y * COLUMNS;
    if (tile.x >= COLUMNS || slice >= sliceCount()) {
        fragColor = vec4(0.0);
        return;
    }
    ivec2 cell = p - tile * cells;
    vec3 light = vec3(0.0);
    int first = (slice / COLUMNS) * COLUMNS;
    // Extinction is spatially uniform. The group entrance depth determines its transmission.
    for (int k = 0; k < first; k += COLUMNS) {
        vec3 group = readRadiance(texelFetch(u_texture, sliceTexel(k + COLUMNS - 1, cell, cells), 0));
        light += exp(-u_density * boundary(k)) * group;
    }
    vec3 own = readRadiance(texelFetch(u_texture, p, 0));
    fragColor = storeRadiance(light + exp(-u_density * boundary(first)) * own);
}
#pragma end
`);
    },

    createApply(): ShaderHandle {
        return Material.compileShader(`#pragma shader "PP Froxel Apply"
#pragma version 300 es
#pragma domain PostProcess
#pragma feature ES_LOG_SCENE_DEPTH
#pragma highprecision
${PARAMS}
#pragma param u_hasSceneDepth float default(1)
${SKY_FOG_LAYERS_PARAMS}

#pragma fragment
precision highp float;
precision highp int;
in vec2 v_texCoord;
uniform highp sampler2D u_texture;
uniform sampler2D u_sceneTexture;
uniform highp sampler2D u_sceneDepth;
out vec4 fragColor;
${GRID}
${RADIANCE_STORAGE}
${RAY_START_GLSL}
${FOG_RAY_SPAN_GLSL}
${SKY_FOG_LAYERS_GLSL}

vec3 atBoundary(int i, ivec2 cell, ivec2 cells) {
    if (i <= 0) return vec3(0.0);
    return readRadiance(texelFetch(u_texture, sliceTexel(min(i, sliceCount()) - 1, cell, cells), 0));
}

vec3 atCell(int slice, float weight, ivec2 cell, ivec2 cells) {
    return mix(atBoundary(slice, cell, cells), atBoundary(slice + 1, cell, cells), weight);
}

vec4 fogAtDepth(float depth) {
    if (u_camera.w < 0.5 && depth <= rayStartDepth()) return vec4(0.0, 0.0, 0.0, 1.0);
    float far = max(u_far, u_near * 1.01);
    float d = depth >= 1.0 ? far : min(length(fogRaySpan(v_texCoord, depth)), far);
    int slice = min(int(coordinate(d)), sliceCount() - 1);
    float start = boundary(slice);
    float end = boundary(slice + 1);
    // Interpolate prefix radiance by how much of this slice's light is scattered.
    float partialTau = u_density * clamp(d - start, 0.0, end - start);
    float fullTau = u_density * (end - start);
    float weight = fogOpacity(partialTau, exp(-partialTau)) / max(fogOpacity(fullTau, exp(-fullTau)), 1e-20);
    ivec2 cells = cellsOf(textureSize(u_texture, 0));
    vec2 c = clamp(v_texCoord * vec2(cells) - 0.5, vec2(0.0), vec2(cells) - 1.0);
    ivec2 lo = ivec2(floor(c));
    ivec2 hi = min(lo + 1, cells - 1);
    vec2 f = c - vec2(lo);
    vec3 radiance = mix(mix(atCell(slice, weight, lo, cells), atCell(slice, weight, ivec2(hi.x, lo.y), cells), f.x),
                        mix(atCell(slice, weight, ivec2(lo.x, hi.y), cells), atCell(slice, weight, hi, cells), f.x), f.y);
    return vec4(radiance * u_intensity, exp(-u_density * d));
}

void main() {
    vec4 src = texture(u_sceneTexture, v_texCoord);
    float depth = readFogDepth(v_texCoord);
    vec4 geometry;
    float surfaceDepth;
    if (skyFogLayers(v_texCoord, depth, geometry, surfaceDepth)) {
        vec3 surface = geometry.rgb;
        if (surfaceDepth < 1.0) {
            vec4 fog = fogAtDepth(surfaceDepth);
            surface = surface * fog.a + fog.rgb * geometry.a;
        }
        vec4 sky = fogAtDepth(1.0);
        vec3 skyColor = max(src.rgb - geometry.rgb, vec3(0.0)) * sky.a + sky.rgb * (1.0 - geometry.a);
        fragColor = compositeSkyFog(surface, geometry.a, skyColor, src.a);
        return;
    }
    if (skipSingleLayerFog(geometry)) { fragColor = geometry; return; }
    vec4 fog = fogAtDepth(depth);
    fragColor = vec4(esFitHDRTarget(src.rgb * fog.a + fog.rgb), src.a);
}
#pragma end
`);
    },
};
