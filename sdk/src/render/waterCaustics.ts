// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/** Sunlight at a water receiver, shared by the surface and underwater passes. */
import { MOST_WATER_CAUSTIC_LAYERS } from './qualitySettings/water';
import { PIXEL_FOOTPRINT_GLSL, WATER_DETAIL_VISIBILITY_GLSL } from './shaderLib';

/** Reconstruct a caustic receiver's normal. The depth reader supplies (depth, validity) in the pass's own depth encoding. */
export function waterReceiverNormalGlsl(readDepth: string, receiverAt: string, view = 'viewDirection(centre)'): string {
    return `vec3 waterReceiverTangent(ivec2 pixel, ivec2 size, ivec2 axis, vec3 centre, float depth) {
    ivec2 before = max(pixel - axis, ivec2(0));
    ivec2 after = min(pixel + axis, size - ivec2(1));
    vec2 a = ${readDepth}(before);
    vec2 b = ${readDepth}(after);
    bool validA = any(notEqual(before, pixel)) && a.y > 0.5;
    bool validB = any(notEqual(after, pixel)) && b.y > 0.5;
    if (!validA && !validB) return vec3(0.0);
    // Use the closer depth on each axis so the tangent stays on the receiver.
    bool forward = validB && (!validA || abs(b.x - depth) <= abs(a.x - depth));
    vec2 uv = (vec2(forward ? after : before) + 0.5) / vec2(size);
    vec3 point = ${receiverAt}(uv, forward ? b.x : a.x);
    return forward ? point - centre : centre - point;
}

vec3 waterReceiverNormal(ivec2 pixel, ivec2 size, float depth, vec3 fallback, out vec3 dx, out vec3 dy) {
    vec3 centre = ${receiverAt}((vec2(pixel) + 0.5) / vec2(size), depth);
    dx = waterReceiverTangent(pixel, size, ivec2(1, 0), centre, depth);
    dy = waterReceiverTangent(pixel, size, ivec2(0, 1), centre, depth);
    vec3 face = cross(dx, dy);
    if (dot(face, face) <= 1e-12) return fallback;
    return normalize(dot(face, ${view}) < 0.0 ? -face : face);
}
`;
}

export const DEFAULT_CAUSTIC_STRENGTH = 0.6;
export const MAX_CAUSTIC_STRENGTH = 4;

/** The same authoring contract for the water material, local body and underwater volume. Lengths are in reference centimetres. */
export const WATER_CAUSTICS = {
    strength: { value: DEFAULT_CAUSTIC_STRENGTH, max: MAX_CAUSTIC_STRENGTH },
    scale: { value: 200, min: 5, max: 200000 },
    speed: { value: 0.35, max: 4 },
} as const;

/** Anchor the procedural pattern near the receiver and retain its world-space phase. */
export function causticPatternFrame(x: number, z: number, scale: number) {
    const highX = Math.fround(x), highZ = Math.fround(z);
    const cell = Math.max(Math.fround(scale), Math.fround(1e-4));
    const p = x / cell, q = z / cell;
    const secondFrequency = Math.fround(1.37);
    // Match the integer lattice period and frequencies in WaterSunShader.hpp.
    const wrap = (v: number) => v - Math.round(v / 10000) * 10000;
    return {
        anchor: { x: highX, y: highZ, z: x - highX, w: z - highZ },
        phase: { x: wrap(p), y: wrap(q), z: wrap(p * secondFrequency), w: wrap(q * secondFrequency) },
    };
}

export const CAUSTIC_PARAMS = `#pragma param u_causticStrength float default(${WATER_CAUSTICS.strength.value}) range(0,${WATER_CAUSTICS.strength.max}) ui(slider) group(Caustics)
#pragma param u_causticScale float default(${WATER_CAUSTICS.scale.value}) range(${WATER_CAUSTICS.scale.min},${WATER_CAUSTICS.scale.max}) ui(slider) unit(length) group(Caustics)
#pragma param u_causticSpeed float default(${WATER_CAUSTICS.speed.value}) range(0,${WATER_CAUSTICS.speed.max}) ui(slider) group(Caustics)`;

// Written by the water each frame (where its caustic field lies, and the bodies' own looks): hidden from a material inspector.
export const CAUSTIC_FIELD_PARAMS = `#pragma param u_causticBodyRect vec4 default(0,0,1,1) ui(hidden)
#pragma param u_causticBodyRectLow vec2 default(0,0) ui(hidden)
#pragma param u_causticBodyOcean vec4 default(0,0,4,0) ui(hidden)
#pragma param u_causticField texture default(black) texel(data) ui(hidden)
#pragma param u_causticRect vec4 default(0,0,0,0) ui(hidden)
#pragma param u_causticRectLow vec2 default(0,0) ui(hidden)
#pragma param u_causticPatternAnchor vec4 default(0,0,0,0) ui(hidden)
#pragma param u_causticPatternPhase vec4 default(0,0,0,0) ui(hidden)
#pragma param u_causticElevation vec4 default(0,1,0,0) ui(hidden)
#pragma param u_causticHeightOrigin float default(0) ui(hidden)`;

// Baked grid endpoints are samples at the bounds, so world UV spans the first to last texel centres.
// The packed surface data places three such grids vertically in one texture.
export const WATER_ZONE_LAYER_GLSL = `vec2 waterZoneTexelUv(vec2 uv, vec2 size) {
    return (clamp(uv, 0.0, 1.0) * (size - 1.0) + 0.5) / size;
}
vec4 waterZoneLayer(vec2 uv, float layer) {
    vec2 size = vec2(textureSize(u_zoneSurfaceData, 0)) / vec2(1.0, 3.0);
    vec2 at = waterZoneTexelUv(uv, size);
    return textureLod(u_zoneSurfaceData, vec2(at.x, (at.y + layer) / 3.0), 0.0);
}`;
export const WATER_ZONE_LAYER_WGSL = `fn waterZoneTexelUv(uv : vec2f, size : vec2f) -> vec2f {
    return (clamp(uv, vec2f(0.0), vec2f(1.0)) * (size - vec2f(1.0)) + vec2f(0.5)) / size;
}
fn waterZoneLayer(uv : vec2f, layer : f32) -> vec4f {
    let size = vec2f(textureDimensions(u_zoneSurfaceData, 0)) / vec2f(1.0, 3.0);
    let at = waterZoneTexelUv(uv, size);
    return textureSampleLevel(u_zoneSurfaceData, u_zoneSurfaceData_s, vec2f(at.x, (at.y + layer) / 3.0), 0.0);
}`;

// Decode the four signed distances before they blend near the shore, like WaterField.at.
// Blend back to the hardware-filtered read outside the band that contains cells crossed by the shore.
export const WATER_ZONE_SHORE_GLSL = `float waterZoneShore(vec2 uv, float encoded, vec2 zoneSize, float range) {
    float e = (encoded - 0.5) * 2.0;
    float distant = e * abs(e) * range;
    ivec2 last = max(ivec2(0), textureSize(u_zoneSurfaceData, 0) / ivec2(1, 3) - 1);
    vec2 stepSize = zoneSize / vec2(max(last, ivec2(1)));
    float stepMax = max(stepSize.x, stepSize.y);
    float farShare = smoothstep(3.0 * stepMax, 4.0 * stepMax, abs(distant));
    if (farShare >= 1.0) return distant;
    vec2 f = clamp(uv, 0.0, 1.0) * vec2(last);
    ivec2 a = ivec2(floor(f)), b = min(a + 1, last);
    vec2 t = f - vec2(a);
    vec4 bytes = vec4(texelFetch(u_zoneSurfaceData, a, 0).r,
        texelFetch(u_zoneSurfaceData, ivec2(b.x, a.y), 0).r,
        texelFetch(u_zoneSurfaceData, ivec2(a.x, b.y), 0).r,
        texelFetch(u_zoneSurfaceData, b, 0).r);
    vec4 q = (bytes - 0.5) * 2.0;
    vec4 d = q * abs(q);
    return mix(mix(mix(d.x, d.y, t.x), mix(d.z, d.w, t.x), t.y) * range, distant, farShare);
}`;
export const WATER_ZONE_SHORE_WGSL = `fn waterZoneShore(uv : vec2f, encoded : f32, zoneSize : vec2f, range : f32) -> f32 {
    let e = (encoded - 0.5) * 2.0;
    let distant = e * abs(e) * range;
    let last = max(vec2i(0), vec2i(textureDimensions(u_zoneSurfaceData, 0)) / vec2i(1, 3) - vec2i(1));
    let stepSize = zoneSize / vec2f(max(last, vec2i(1)));
    let stepMax = max(stepSize.x, stepSize.y);
    let farShare = smoothstep(3.0 * stepMax, 4.0 * stepMax, abs(distant));
    if (farShare >= 1.0) { return distant; }
    let f = clamp(uv, vec2f(0.0), vec2f(1.0)) * vec2f(last);
    let a = vec2i(floor(f));
    let b = min(a + vec2i(1), last);
    let t = f - vec2f(a);
    let bytes = vec4f(textureLoad(u_zoneSurfaceData, a, 0).r,
        textureLoad(u_zoneSurfaceData, vec2i(b.x, a.y), 0).r,
        textureLoad(u_zoneSurfaceData, vec2i(a.x, b.y), 0).r,
        textureLoad(u_zoneSurfaceData, b, 0).r);
    let q = (bytes - vec4f(0.5)) * 2.0;
    let d = q * abs(q);
    return mix(mix(mix(d.x, d.y, t.x), mix(d.z, d.w, t.x), t.y) * range, distant, farShare);
}`;

export const CAUSTIC_ATLAS_SIDE = 4;
export const CAUSTIC_SLICES = CAUSTIC_ATLAS_SIDE * CAUSTIC_ATLAS_SIDE;

// The receiver capture writes the shadow shader's 24-bit linear depth in RGB.
// Its near plane includes wave crests; the far plane is the volume's optical reach.
export const CAUSTIC_RECEIVER_GLSL = `float receiverPlaneDepth(vec4 record, vec4 levels) {
    float reach = levels.w * ${CAUSTIC_SLICES - 1}.0;
    float head = max(levels.x + levels.y - levels.z, 0.0) + reach * 0.01;
    float z = 2.0 * dot(record.rgb, vec3(1.0, 1.0/255.0, 1.0/65025.0)) - 1.0;
    return z * (head + reach) - head;
}`;

export const SUN_OPTICS_GLSL = `const float WATER_IOR = 1.333;
vec3 waterSunRay(vec3 sun, vec3 normal) {
    return -refract(-sun, normal, 1.0 / WATER_IOR);
}
float waterSunFlux(float airCos, float waterCos) {
    float rs = (airCos - WATER_IOR * waterCos) / max(airCos + WATER_IOR * waterCos, 1e-4);
    float rp = (WATER_IOR * airCos - waterCos) / max(WATER_IOR * airCos + waterCos, 1e-4);
    return airCos * (1.0 - 0.5 * (rs * rs + rp * rp)) / max(waterCos, 1e-4);
}
`;

// Surface receivers use the render frame. Underwater receivers are relative
// to the eye, so rebase the field before adding its low coordinate bits.
export function causticsGlsl(origin: string): string {
    return `precision highp int;
${PIXEL_FOOTPRINT_GLSL}
float causticHash(ivec2 cell) {
    vec2 p = fract(vec2((cell * ivec2(1031, 1030)) % ivec2(10000)) * 0.0001);
    p += dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x);
}
float causticNoise(vec2 p) {
    ivec2 i = ivec2(floor(p));
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(causticHash(i), causticHash(i + ivec2(1, 0)), f.x),
               mix(causticHash(i + ivec2(0, 1)), causticHash(i + ivec2(1, 1)), f.x), f.y);
}
${WATER_DETAIL_VISIBILITY_GLSL}
float causticPattern(vec2 local, float t, float layers, float pixel) {
    vec2 p = local + u_causticPatternPhase.xy;
    vec2 q = local * 1.37 + u_causticPatternPhase.zw;
    float sum = 0.0;
    float weight = 1.0;
    float norm = 0.0;
    for (int i = 0; i < ${MOST_WATER_CAUSTIC_LAYERS}; ++i) {
        if (float(i) >= layers) break;
        float s = exp2(float(i));
        float keep = waterDetailVisibility(pixel * s * 1.37);
        // The fourth-power thread averages about 0.15 over the two noise fields.
        float energy = 0.15;
        if (keep > 0.0) {
            float a = causticNoise(p * s + vec2(0.31, 0.12) * t * (1.0 + 0.3 * float(i)) + 7.0 * float(i));
            float b = causticNoise(q * s - vec2(0.17, 0.4) * t * (1.0 + 0.2 * float(i)) + 31.0 * float(i));
            float thread = max(1.0 - abs(a - b) * 3.2, 0.0);
            energy = mix(energy, thread * thread * thread * thread, keep);
        }
        sum += weight * energy;
        norm += weight;
        weight *= 0.55;
    }
    return clamp(sum / norm * 2.2, 0.0, 1.0);
}

// Receiver positions are render-relative. Subtract each world-space window in the same frame before sampling.
${SUN_OPTICS_GLSL}
${CAUSTIC_RECEIVER_GLSL}
vec4 waterMoment(vec2 uv, float layer) {
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec4(0.0);
    float border = 0.5 * ${CAUSTIC_ATLAS_SIDE}.0 * u_causticRect.w / u_causticRect.z;
    vec2 tile = vec2(mod(layer, ${CAUSTIC_ATLAS_SIDE}.0), floor(layer / ${CAUSTIC_ATLAS_SIDE}.0));
    vec2 at = (tile + clamp(uv,vec2(border),vec2(1.0-border))) / ${CAUSTIC_ATLAS_SIDE}.0;
    return textureLod(u_causticField, vec2((at.x+2.0)/3.0,at.y), 0.0) * (255.0 / 32.0);
}
vec3 waterMomentRay(vec4 moment) {
    vec2 h = clamp(2.0 * moment.gb / moment.r - 1.0, -1.0, 1.0);
    return normalize(vec3(h.x,sqrt(max(1.0-dot(h,h),1e-5)),h.y));
}
vec2 causticCornerInFrame(vec2 high, vec2 low) {
    return clamp((high - u_renderOrigin.xz) - ${origin}.xz, vec2(-1e30), vec2(1e30)) + (low - u_renderOriginLow.xz);
}
float causticHeightInFrame(float height) {
    return ((u_causticHeightOrigin - u_renderOrigin.y) - ${origin}.y) + (height - u_renderOriginLow.y);
}
// Coordinates refer to the receiver actually sampled by the view. The atlas stores an additive
// sum over all incident surface cells, including multiple branches at a fold.
bool waterSunBundle(vec3 receiver, float depth, vec3 up, vec3 meanRay, float time, bool surface, float footprint,
                    out vec3 ray, out float travel, out float focus) {
    ray = meanRay;
    travel = max(depth, 0.0) / max(dot(meanRay, up), 0.08);
    bool baked = u_causticRect.z > 0.0;
    float planeDepth = causticHeightInFrame(u_causticElevation.z) - receiver.y;
    float stepDepth = u_causticElevation.w;
    vec2 uv = vec2(0.0);
    float fade = 0.0;
    if (baked && planeDepth >= -stepDepth && planeDepth < ${CAUSTIC_SLICES - 1}.0 * stepDepth) {
        uv = (receiver.xz - causticCornerInFrame(u_causticRect.xy, u_causticRectLow) + meanRay.xz * (planeDepth/max(meanRay.y,0.08))) / u_causticRect.z;
        vec2 edge = min(uv, 1.0-uv);
        fade = smoothstep(0.025,0.09,min(edge.x,edge.y)) * (1.0-smoothstep(${CAUSTIC_SLICES - 2}.0,${CAUSTIC_SLICES - 1}.0,planeDepth/stepDepth));
    }
    // A procedural pattern serves previews and the low tier. A baked receiver uses it outside
    // the field and through its border fade. Share the call across these paths for inlining drivers.
    bool wantPattern = depth > 0.0 && (u_causticRect.z == 0.0 || (baked && surface)) && fade < 1.0;
    vec2 entry = (receiver.xz - causticCornerInFrame(u_causticPatternAnchor.xy, u_causticPatternAnchor.zw)) + meanRay.xz * travel;
    float cell = max(u_causticScale, 1e-4);
    float far = wantPattern ? causticPattern(entry / cell, time*u_causticSpeed, u_causticLayers, footprint / cell) : 0.0;
    focus = far;
    if (fade <= 0.0) return true;
    int n = textureSize(u_causticField,0).y;
    ivec2 texel = clamp(ivec2(uv*float(n)),ivec2(0),ivec2(n-1));
    vec4 record = texelFetch(u_causticField, ivec2(n,0)+texel, 0);
    float behind = planeDepth - receiverPlaneDepth(record,u_causticElevation);
    float tolerance = 2.5*u_causticRect.w;
    // Geometry hidden from the refracted sun receives no concentrated light.
    if (record.a > 0.25 && behind > tolerance) return false;
    vec4 m;
    if (surface && record.a > 0.25 && behind >= -tolerance) {
        m = textureLod(u_causticField, vec2(uv.x/3.0,uv.y), 0.0) * (255.0/32.0);
    } else {
        // The water between the wave and its first solid hit samples a coarser 3D field.
        float layer = clamp(planeDepth/stepDepth,0.0,${CAUSTIC_SLICES - 1}.0);
        float base = floor(layer), nextLayer = min(base+1.0,${CAUSTIC_SLICES - 1}.0), part = fract(layer);
        m = mix(waterMoment(uv,base), waterMoment(uv,nextLayer), part);
        // The coordinates remove the flat sun ray's drift. A bent bundle still moves sideways
        // between slices. Follow its measured direction to the two footprints that reach this depth.
        if (m.r > 1e-4 && part > 0.0) {
            vec3 localRay = waterMomentRay(m);
            vec2 drift = (meanRay.xz/max(meanRay.y,0.08) - localRay.xz/max(localRay.y,0.08)) * (stepDepth/u_causticRect.z);
            m = mix(waterMoment(uv - part*drift,base), waterMoment(uv + (1.0-part)*drift,nextLayer), part);
        }
    }
    if (m.r <= 1e-4) { focus = far * (1.0 - fade); return true; }
    vec3 arriving = waterMomentRay(m);
    ray = normalize(mix(meanRay,arriving,fade));
    float projectedPath = max(planeDepth,0.0)/max(meanRay.y,0.08) + (m.a/m.r-1.0)*(16.0*stepDepth);
    travel = max(mix(travel, projectedPath, fade), 0.0);
    focus = mix(far, max(m.r-1.0,0.0), fade);
    return true;
}

vec3 waterReceiverLight(vec3 receiver, vec3 receiverN, vec3 up, float depth, vec3 sun, vec4 sunlight,
                         vec3 extinction, float strength, float time, vec3 receiverDx, vec3 receiverDy) {
    if (u_causticBodyOcean.w > 0.5) {
        vec2 uv = (receiver.xz - causticCornerInFrame(u_causticBodyRect.xy, u_causticBodyRectLow)) / max(u_causticBodyRect.zw, vec2(1e-5));
        vec2 body = u_causticBodyOcean.xy;
        if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
            body = waterZoneLayer(uv, 2.0).rg * vec2(u_causticBodyOcean.z, 1.0);
        }
        strength = strength * (1.0 - body.y) + body.x;
    }
    float airCos = dot(sun, up);
    if (airCos <= 0.0 || sunlight.a <= 0.0 || strength <= 0.0) return vec3(0.0);
    vec3 meanRay = waterSunRay(sun, up);
    // Project the receiver's neighbouring samples back along the mean sun
    // ray, since the procedural pattern is sampled at the water surface.
    vec2 slope = meanRay.xz / max(dot(meanRay, up), 0.08);
    vec2 entryDx = receiverDx.xz - slope * dot(receiverDx, up);
    vec2 entryDy = receiverDy.xz - slope * dot(receiverDy, up);
    float footprint = pixelFootprintMajorAxis(vec3(entryDx, 0.0), vec3(entryDy, 0.0));
    vec3 ray;
    float travel, focus;
    if (!waterSunBundle(receiver, depth, up, meanRay, time, true, footprint, ray, travel, focus)) return vec3(0.0);
    return sunlight.rgb * (strength * focus * max(dot(receiverN, ray), 0.0) * waterSunFlux(airCos, dot(meanRay, up))
         * min(sunlight.a, 2.0) * 0.5) * exp(-extinction * travel);
}
`;
}

export const CAUSTICS_GLSL = causticsGlsl('vec3(0.0)');
