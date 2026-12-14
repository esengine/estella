// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "./DynamicGI.hpp"
#include "./RenderContext.hpp"
#include "./ScreenTexelWGSL.hpp"
#include "./SceneDepthWGSL.hpp"
#include "../rhi/GfxDevice.hpp"
#include "../../core/Log.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <string>

namespace esengine {

namespace {

constexpr u32 kInstanceVec4 = 24;
constexpr u32 kProbeSize = 8;
constexpr u32 kProbeTexels = 3;  // the vector that integrates a probe against a normal, one texel a colour channel

/// The header the SDK writes (sdk/src/gi/gpuScene.ts), by index.
enum Header : u32 {
    kDim = 0, kCell, kOriginX, kOriginY, kOriginZ, kReach, kInstances, kPixels,
    kSunX, kSunY, kSunZ, kSunOn, kSunR, kSunG, kSunB, kBias, kRange, kTolerance, kSkyR, kSkyG, kSkyB, kHit, kLevels, kLights,
    /// Levels 1 and 2, eight floats each: dim, cell, origin x y z, reach, offset, owner offset. Then the lights, sixteen floats each.
    kLevelBlock = 24, kLightBlock = 40, kHeaderSize = 40,
    /// After the lights: how much fatter than its mesh the fattest body's field is.
    kGrowth = 40 + 8 * 16
};
constexpr u32 kMaxLevels = 3, kMaxLights = 8, kLightFloats = 16;

struct ParamsBlock {
    f32 sdf[4];
    i32 origin[4];
    u32 counts[4];
    f32 sunDir[4];
    f32 sunRad[4];
    f32 trace[4];
    f32 sky[4];
    f32 misc[4];
    i32 levelA[kMaxLevels][4];  // origin xyz, cells per axis
    f32 levelB[kMaxLevels][4];  // cell size, reach
    u32 levelC[kMaxLevels][4];  // where the field starts in the buffer, and its owner words
    f32 lights[kMaxLights * 4][4];
};
static_assert(sizeof(ParamsBlock) == 128 + 3 * 48 + 512, "the GI block: eight vec4s, three levels, eight lights of four");

#ifdef ES_ENABLE_WEBGPU
// The CPU twin of what is here is in sdk/src/gi (globalSdf.ts sphereTrace, surfaceCache.ts lookup, screenProbes.ts tracePoint);
// pipeline/tests/gi-lab.test.ts holds the twin to Cycles, and tools/gi/check-sdf-wgsl.mjs ran the trace of this on a GPU.
//
// An instance is 24 vec4, laid out in sdk/src/gi/gpuScene.ts; a face slot of width 0 (an inner card a mesh has not) is skipped.
const char* kCommon = R"WGSL(
struct GI {
    sdf : vec4f,       // x: levels of the field, y: lights, w: intensity
    origin : vec4i,    // w: the frame
    counts : vec4u,    // x: instances, y: card pixels, z: probe tiles x, w: probe tiles y
    sunDir : vec4f,    // xyz: toward the sun; w: 1 when there is one
    sunRad : vec4f,    // rgb: radiance; w: how far off a surface a ray starts
    trace : vec4f,     // x: how far a ray looks, y: card tolerance, z: blend, w: hit fraction of a cell
    sky : vec4f,       // rgb: what a ray that meets nothing brings
    misc : vec4f,      // x: how many frames the cards are spread over; y: 1 of every this many rays of a probe is traced a frame; z: pixels between probes; w: how much fatter than its mesh a body's field is
    levelA : array<vec4i, 3>,   // per level: the first cell of its window, cells per axis
    levelB : array<vec4f, 3>,   // per level: cell size, reach
    levelC : array<vec4u, 3>,   // per level: where its field starts in sdfData, and its owner words
    lights : array<vec4f, 32>,  // eight lights of four: position and reach | colour and kind | aim and falloff | inner radius and cone cosines
};
@group(0) @binding(1) var<uniform> gi : GI;
@group(0) @binding(2) var<storage, read> sdfData : array<f32>;
@group(0) @binding(3) var<storage, read> insts : array<vec4f>;
@group(0) @binding(4) var<storage, read> cardPix : array<vec4u>;
@group(0) @binding(5) var<storage, read> radIn : array<vec4f>;

const PI : f32 = 3.14159265;

fn cellValue(l : u32, c : vec3i) -> f32 {
    let d = gi.levelA[l].w;
    let w = c & vec3i(d - 1);
    return sdfData[gi.levelC[l].x + u32(w.x + w.y * d + w.z * d * d)];
}
fn sdfSample(l : u32, p : vec3f) -> f32 {
    let g = p / gi.levelB[l].x - vec3f(0.5);
    let i0 = vec3i(floor(g));
    let f = g - vec3f(i0);
    let c000 = cellValue(l, i0);
    let c100 = cellValue(l, i0 + vec3i(1, 0, 0));
    let c010 = cellValue(l, i0 + vec3i(0, 1, 0));
    let c110 = cellValue(l, i0 + vec3i(1, 1, 0));
    let c001 = cellValue(l, i0 + vec3i(0, 0, 1));
    let c101 = cellValue(l, i0 + vec3i(1, 0, 1));
    let c011 = cellValue(l, i0 + vec3i(0, 1, 1));
    let c111 = cellValue(l, i0 + vec3i(1, 1, 1));
    return mix(mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y), mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y), f.z);
}
// The finest level whose window holds p at least a cell from its edge, or -1.
fn levelAt(p : vec3f) -> i32 {
    for (var l = 0u; l < u32(gi.sdf.x); l = l + 1u) {
        let c = p / gi.levelB[l].x - vec3f(gi.levelA[l].xyz);
        if (all(c >= vec3f(1.0)) && all(c <= vec3f(f32(gi.levelA[l].w) - 1.0))) { return i32(l); }
    }
    return -1;
}
// Distance along dir to the first surface within maxT, or -1. A ray that starts inside a body hits at 0. It walks the finest level
// that holds it and hands over to a coarser one where the finer ends.
fn sdfTrace(origin : vec3f, dir : vec3f, maxT : f32) -> f32 {
    var t = 0.0;
    for (var i = 0; i < 160; i = i + 1) {
        if (t >= maxT) { return -1.0; }
        let p = origin + dir * t;
        let li = levelAt(p);
        if (li < 0) { return -1.0; }
        let l = u32(li);
        let cell = gi.levelB[l].x;
        // Far from anything (the cell the point is in says so by more than three cells) one read is enough: the field there, less the
        // farthest a point can be from its cell centre, is a distance nothing is nearer than. Close to a surface the 8 reads of a trilinear.
        let near = cellValue(l, vec3i(floor(p / cell)));
        if (near > cell * 3.0) { t = t + near - cell * 0.87; continue; }
        let d = sdfSample(l, p);
        if (d < cell * gi.trace.w) { return t; }
        t = t + max(d, cell * 0.25);
    }
    return -1.0;
}
// How far off its surface a ray from p (facing n) starts: half a cell of p's level past what the body was grown by there, which the field
// at p says (a surface reads minus its skin: nothing where the body is a cell thick, see GlobalSdf.grownBox and the mesh bake's growThin).
// Farther, and a gap a few cells wide between two bodies is a gap the ray starts most of the way across.
fn liftAt(p : vec3f, n : vec3f) -> f32 {
    let l = u32(max(levelAt(p), 0));
    let cell = gi.levelB[l].x;
    let lift = max(-sdfSample(l, p), 0.0) + 0.5 * cell;
    // The cells of a coarse level round a thin wall read shallower than its skin is: where the point is still not half a cell clear, the rest.
    return lift + clamp(0.5 * cell - sdfSample(l, p + n * lift), 0.0, cell);
}
// Where a ray from a surface point may start. Lifted off its own surface the point can still be inside what a trace calls a hit of ANOTHER
// surface (a wall the next wall over meets: the corner of a room), and every ray from there would hit at 0 and bring nothing, which is a
// black band along every edge of the room, as wide as the cell is coarse. It is moved out along the field's slope until it is clear.
fn clearOrigin(o : vec3f, seen : bool) -> vec3f {
    var p = o;
    for (var i = 0; i < 3; i = i + 1) {
        let li = levelAt(p);
        if (li < 0) { return p; }
        let l = u32(li);
        let cell = gi.levelB[l].x;
        let want = cell * (gi.trace.w + 0.25);
        let d = sdfSample(l, p);
        if (d >= want) { return p; }
        // Under the surface of another body (a card pixel of a wall's end, buried in the wall it meets): left where it is, to bring nothing.
        // Moved out it would come up on whichever side is nearer, the lit outside of a sealed room among them, and the room would leak.
        // A point the eye sees (`seen`: a screen probe) is under nothing, whatever the field says of it a tenth of a cell from a wall.
        if (!seen && i == 0 && d < cell * 0.1) { return p; }
        let h = cell * 0.5;
        let g = vec3f(sdfSample(l, p + vec3f(h, 0.0, 0.0)) - sdfSample(l, p - vec3f(h, 0.0, 0.0)),
                      sdfSample(l, p + vec3f(0.0, h, 0.0)) - sdfSample(l, p - vec3f(0.0, h, 0.0)),
                      sdfSample(l, p + vec3f(0.0, 0.0, h)) - sdfSample(l, p - vec3f(0.0, 0.0, h)));
        let len = length(g);
        if (len < 1e-6) { return p; }
        p = p + g / len * (want - d);
    }
    return p;
}

// Whether p is clear of every body by what a trace calls a hit, in the level that holds it.
fn sdfClear(p : vec3f) -> bool {
    let li = levelAt(p);
    if (li < 0) { return true; }
    return sdfSample(u32(li), p) >= gi.levelB[u32(li)].x * gi.trace.w;
}
// Where the ray from the surface point pos (facing n) along d starts: as high off it as the lifted point `origin`, but on the ray's own
// line. From above pos a floor sees over a sill and every shadow's edge moves by the lift. The lifted point is kept by a ray too shallow
// to be that high within four lifts (lower, it meets its own wall at once) and by one with anything but its own surface by the way.
fn rayStart(pos : vec3f, n : vec3f, origin : vec3f, lift : f32, d : vec3f, state : vec2f) -> vec3f {
    let rise = dot(d, n);
    if (rise < 0.25 || state.x < 0.5) { return origin; }
    let l = u32(max(levelAt(origin), 0));
    let cell = gi.levelB[l].x;
    let along = lift / rise;
    let start = pos + d * along;
    let steps = ceil(along / cell);
    if (steps > 6.0) { return origin; }
    let skin = lift - 0.5 * cell;
    for (var k = 1.0; k <= steps; k = k + 1.0) {
        let s = along * (k / steps);
        // What the ray's own surface alone would read there, a quarter cell allowed: a wall's end standing in the way reads less.
        let v = sdfSample(l, pos + d * s);
        if (v < s * rise - skin - 0.25 * cell) { return origin; }
        // The last of them is the start itself, which must be clear as a trace counts it.
        if (k == steps && (v < cell * gi.trace.w || levelAt(start) != i32(l)) && !sdfClear(start)) { return origin; }
        // And from the lifted point where that was moved (`state.y`): it is in the room where pos may be under the wall its card runs beneath.
        if (state.y > 0.5 && !sdfClear(mix(origin, start, k / steps))) { return origin; }
    }
    return start;
}
// What rayStart needs of a lifted point that every ray from it shares: whether it is clear, and whether clearOrigin moved it off `lifted`.
fn originState(origin : vec3f, lifted : vec3f, lift : f32) -> vec2f {
    return vec2f(select(0.0, 1.0, sdfClear(origin)), select(0.0, 1.0, distance(origin, lifted) > 1e-3 * lift));
}

)WGSL"
R"WGSL(
fn instBase(i : u32) -> u32 { return i * 24u; }
fn faceAxes(face : u32) -> vec2u {
    let axis = face / 2u;
    if (axis == 0u) { return vec2u(1u, 2u); }
    if (axis == 1u) { return vec2u(0u, 2u); }
    return vec2u(0u, 1u);
}
fn comp(v : vec3f, k : u32) -> f32 { return select(select(v.z, v.y, k == 1u), v.x, k == 0u); }
fn setComp(v : vec3f, k : u32, x : f32) -> vec3f {
    var r = v;
    if (k == 0u) { r.x = x; } else if (k == 1u) { r.y = x; } else { r.z = x; }
    return r;
}
fn unpackNormal(w0 : u32, w1 : u32) -> vec3f {
    let nx = f32(bitcast<i32>((w0 >> 16u) << 24u) >> 24u) / 127.0;
    let ny = f32(bitcast<i32>((w0 >> 24u) << 24u) >> 24u) / 127.0;
    let nz = f32(bitcast<i32>(w1 << 24u) >> 24u) / 127.0;
    return vec3f(nx, ny, nz);
}
fn unpackColour(w : u32) -> vec3f {
    return vec3f(f32(w & 255u), f32((w >> 8u) & 255u), f32((w >> 16u) & 255u)) / 255.0;
}

)WGSL" R"WGSL(
// What the cards of one instance say a ray brings back from the surface it hit at point, travelling along dir: the cards nearest it,
// blended by how squarely the ray meets each, from the pixel whose surface is within the tolerance of the point. w is how far that pixel is (and
// the tolerance more where the point is beside the face, not on it), or -1 when no card of the instance holds the point.
fn lookupIn(i : u32, point : vec3f, dir : vec3f, tol : f32, slack : f32) -> vec4f {
    let b = instBase(i);
    let wmin = insts[b + 7u];
    let wmax = insts[b + 8u];
    if (any(point < wmin.xyz - vec3f(tol)) || any(point > wmax.xyz + vec3f(tol))) { return vec4f(0.0); }
    let r0 = insts[b + 4u]; let r1 = insts[b + 5u]; let r2 = insts[b + 6u];
    let local = vec3f(dot(r0.xyz, point) + r0.w, dot(r1.xyz, point) + r1.w, dot(r2.xyz, point) + r2.w);
    var d = vec3f(dot(r0.xyz, dir), dot(r1.xyz, dir), dot(r2.xyz, dir));
    d = d / max(length(d), 1e-9);
    let lmin = insts[b + 9u].xyz;
    let lmax = insts[b + 10u].xyz;
    let scale = wmin.w;
    let cell = wmax.w;
    // Along each axis the ray has a share of, the face the point is nearer, and the one the ray came in by where it is no farther. A ray
    // that leaves a thin wall and is said to meet it at once has only its far face to have come in by: in a sealed room, the sunlit one.
    // Only the axes about as near as the nearest are read: a lintel's underside is within reach of a hit on the wall above it.
    var offs = array<f32, 3>(1e30, 1e30, 1e30);
    var lights = array<vec3f, 3>(vec3f(0.0), vec3f(0.0), vec3f(0.0));
    var weights = array<f32, 3>(0.0, 0.0, 0.0);
    for (var axis = 0u; axis < 3u; axis = axis + 1u) {
        let da = comp(d, axis);
        let weight = abs(da);
        if (weight < 0.05) { continue; }
        let uv = faceAxes(axis * 2u);
        let lu = comp(local, uv.x); let lv = comp(local, uv.y);
        if (lu < comp(lmin, uv.x) - cell || lu > comp(lmax, uv.x) + cell || lv < comp(lmin, uv.y) - cell || lv > comp(lmax, uv.y) + cell) { continue; }
        let fu = clamp((lu - comp(lmin, uv.x)) / max(comp(lmax, uv.x) - comp(lmin, uv.x), 1e-9), 0.0, 0.99999);
        let fv = clamp((lv - comp(lmin, uv.y)) / max(comp(lmax, uv.y) - comp(lmin, uv.y), 1e-9), 0.0, 0.99999);
        let ext = comp(lmax, axis) - comp(lmin, axis);
        let la = comp(local, axis);
        let entered = select(0u, 1u, da > 0.0);
        var off = 1e30;
        var at = 0u;
        var slot = 0u;
        var short = 0.0;
        var depthAt = 0.0;
        // The two faces of the axis, then the inner card behind each (a room's inner walls), where the mesh has them.
        for (var side = 0u; side < 4u; side = side + 1u) {
            let face = axis * 2u + select(entered, 1u - entered, (side & 1u) == 1u);
            let faceSlot = face + select(0u, 6u, side >= 2u);
            let f = insts[b + 11u + faceSlot];
            if (f.x < 0.5) { continue; }
            let idx = u32(f.z) + u32(floor(fu * f.x)) + u32(floor(fv * f.y)) * u32(f.x);
            let pix = cardPix[idx];
            let depth16 = pix.x & 0xffffu;
            if (depth16 == 65535u) { continue; }
            let pointDepth = select(la - comp(lmin, axis), comp(lmax, axis) - la, face % 2u == 0u);
            let under = (pointDepth - f32(depth16) / 65534.0 * ext) * scale;
            let faceOff = abs(under);
            // A hit is on a face or short of it, never under it; and met from behind, a face answers only for the ray that has just left
            // it. A ray inside a room that is one mesh is near the OUTER face of the wall it meets and a hand under the roof, both in
            // the sun: without this they answer for it wherever the inner card has no pixel. `slack` is what a hit may be off by.
            if (under > slack || (faceOff > slack && dot(unpackNormal(pix.x, pix.y), d) > 0.0)) { continue; }
            if (faceOff < off) { off = faceOff; at = idx; slot = faceSlot; short = -under; depthAt = f32(depth16); }
        }
        if (off > tol) { continue; }
        // Beside the face and not on it (a ray that passes a quarter of a cell from a body's edge is a hit): it answers only where nothing
        // has the point within its outline, or a lamp on a wall is as much wider as the cell is coarse and the room that much brighter.
        let beside = lu < comp(lmin, uv.x) || lu > comp(lmax, uv.x) || lv < comp(lmin, uv.y) || lv > comp(lmax, uv.y);
        offs[axis] = off + select(0.0, tol, beside);
        // The hit is short of the face by what a trace stops short by (most of a cell in a coarse level), and the pixel under it is not
        // the one the ray was going to: on along the ray to the face, where that stays on it. From a ceiling, through a window, the
        // ground half a metre nearer the house than where the ray lands is in the house's shadow and the landing place in the sun.
        if (short > 0.0) {
            let on = short / scale / max(weight, 0.25);
            let lu2 = lu + comp(d, uv.x) * on; let lv2 = lv + comp(d, uv.y) * on;
            if (lu2 >= comp(lmin, uv.x) && lu2 < comp(lmax, uv.x) && lv2 >= comp(lmin, uv.y) && lv2 < comp(lmax, uv.y)) {
                let f = insts[b + 11u + slot];
                let px2 = u32(floor((lu2 - comp(lmin, uv.x)) / max(comp(lmax, uv.x) - comp(lmin, uv.x), 1e-9) * f.x));
                let py2 = u32(floor((lv2 - comp(lmin, uv.y)) / max(comp(lmax, uv.y) - comp(lmin, uv.y), 1e-9) * f.y));
                let idx2 = u32(f.z) + min(px2, u32(f.x) - 1u) + min(py2, u32(f.y) - 1u) * u32(f.x);
                let depth2 = cardPix[idx2].x & 0xffffu;
                // The same surface, not a step of the mesh the ray would have met before it.
                if (depth2 != 65535u && abs(f32(depth2) - depthAt) / 65534.0 * ext * scale <= 0.5 * tol) { at = idx2; }
            }
        }
        lights[axis] = radIn[at].xyz;
        weights[axis] = weight;
    }
    let nearest = min(offs[0], min(offs[1], offs[2]));
    if (nearest > 1e29) { return vec4f(0.0); }
    var sum = vec3f(0.0);
    var total = 0.0;
    for (var axis = 0u; axis < 3u; axis = axis + 1u) {
        if (offs[axis] > nearest + 0.25 * tol) { continue; }
        sum = sum + weights[axis] * lights[axis];
        total = total + weights[axis];
    }
    return vec4f(sum / max(total, 1e-6), nearest);
}

// Which instance a cell of a level is nearest to (id + 1; 0 for none, 127 for an id the table cannot hold). The words after the field hold four each.
fn ownerAt(l : u32, c : vec3i) -> u32 {
    let d = gi.levelA[l].w;
    let w = c & vec3i(d - 1);
    let idx = u32(w.x + w.y * d + w.z * d * d);
    return (bitcast<u32>(sdfData[gi.levelC[l].y + (idx >> 2u)]) >> ((idx & 3u) * 8u)) & 127u;
}

// What a ray brings back from the surface it hit at point. The field names the instance the point's cell is nearest, whose cards are
// asked first; where its nearest face is over a cell and a mesh's own growth off (under a ceiling beside a wall the cell is the wall's),
// the instances the eight cells round the point are nearest are, and the nearest wins. All of them only where a cell cannot name its own.
fn lookup(point : vec3f, dir : vec3f) -> vec3f {
    let l = u32(max(levelAt(point), 0));
    let cell = gi.levelB[l].x;
    let tol = max(gi.trace.y, cell * 1.5);
    let slack = 0.5 * cell + gi.misc.w;
    let owner = ownerAt(l, vec3i(floor(point / cell)));
    var best = vec3f(0.0);
    var bestError = 1e30;
    if (owner > 0u && owner < 127u && owner <= gi.counts.x) {
        let r = lookupIn(owner - 1u, point, dir, tol, slack);
        if (r.w >= 0.0 && r.w <= cell + gi.misc.w) { return r.xyz; }
        if (r.w >= 0.0) { bestError = r.w; best = r.xyz; }
    }
    // The surface a ray met is within a cell of where it stopped, so its instance is the nearest of one of the cells round the point.
    let corner = vec3i(floor(point / cell - vec3f(0.5)));
    var asked = array<u32, 8>(owner, 0u, 0u, 0u, 0u, 0u, 0u, 0u);
    var count = 1u;
    var unnamed = owner == 127u;
    for (var k = 0u; k < 8u; k = k + 1u) {
        let o = ownerAt(l, corner + vec3i(i32(k & 1u), i32((k >> 1u) & 1u), i32(k >> 2u)));
        if (o == 127u) { unnamed = true; }
        if (o == 0u || o >= 127u || o > gi.counts.x) { continue; }
        var seen = false;
        for (var j = 0u; j < count; j = j + 1u) { if (asked[j] == o) { seen = true; } }
        if (seen) { continue; }
        asked[count] = o;
        count = count + 1u;
        let r = lookupIn(o - 1u, point, dir, tol, slack);
        if (r.w >= 0.0 && r.w < bestError) { bestError = r.w; best = r.xyz; }
    }
    // An instance past the 126th has no number a cell can hold: by one of those, every instance is asked.
    if (unnamed) {
        for (var i = 0u; i < gi.counts.x; i = i + 1u) {
            let r = lookupIn(i, point, dir, tol, slack);
            if (r.w >= 0.0 && r.w < bestError) { bestError = r.w; best = r.xyz; }
        }
    }
    return best;
}

// The frame falloff of a light over a distance (distanceFalloff in ShaderHeadersWGSL.cpp): held at full to the inner radius, ramped to the reach
// raised to the power fy; or, for fy < 0, 1 / d^2 in metres (-fy world units to one) let go over the reach.
fn lightFalloff(dist : f32, reach : f32, inner : f32, fy : f32) -> f32 {
    let ramp = clamp((reach - dist) / max(reach - inner, 1e-4), 0.0, 1.0);
    let shaped = pow(ramp, max(fy, 1e-3));
    let metres = dist / max(-fy, 1e-4);
    let q = dist / max(reach, 1e-4);
    let w = clamp(1.0 - q * q * q * q, 0.0, 1.0);
    return select(shaped, w * w / max(metres * metres, 0.01), fy < 0.0);
}

// What the point and spot lights give a surface at pos facing n, shadowed by the field: each is a ray from just off the surface to the light.
fn lightsDirect(pos : vec3f, n : vec3f, origin : vec3f, lift : f32, state : vec2f) -> vec3f {
    var sum = vec3f(0.0);
    for (var i = 0u; i < u32(gi.sdf.y); i = i + 1u) {
        let a = gi.lights[i * 4u]; let b = gi.lights[i * 4u + 1u]; let c = gi.lights[i * 4u + 2u]; let d = gi.lights[i * 4u + 3u];
        let to = a.xyz - pos;
        let dist = length(to);
        if (dist < 1e-4 || dist >= a.w) { continue; }
        let dir = to / dist;
        let ndl = dot(n, dir);
        if (ndl <= 0.0) { continue; }
        var atten = lightFalloff(dist, a.w, d.x, c.w);
        if (b.w > 1.5) { atten = atten * smoothstep(d.z, d.y, dot(c.xyz, -dir)); }
        if (atten <= 0.0) { continue; }
        let start = rayStart(pos, n, origin, lift, dir, state);
        let t = sdfTrace(start, dir, max(dist - length(start - pos) - gi.sunRad.w, 0.0));
        if (t < 0.0) { sum = sum + b.xyz * atten * ndl; }
    }
    return sum;
}

fn hash3(a : u32, b : u32, c : u32) -> f32 {
    var h = (a * 73856093u) ^ (b * 19349663u) ^ (c * 83492791u);
    h = (h ^ (h >> 16u)) * 0x45d9f3bu;
    h = h ^ (h >> 16u);
    return f32(h) / 4294967296.0;
}
// The direction at a point of the octahedral square (xyz) and the solid angle a ray drawn there stands for, over the mean (w): 1 / (pi r^3),
// r the point's distance on the octahedron. A face's middle covers 3 * sqrt(3) times what a corner does; rays counted alike hear the axes
// three times too loud.
fn octahedral(u : f32, v : f32) -> vec4f {
    let x = u * 2.0 - 1.0; let y = v * 2.0 - 1.0;
    var p = vec2f(x, y);
    let z = 1.0 - abs(x) - abs(y);
    if (z < 0.0) { p = vec2f((1.0 - abs(y)) * select(-1.0, 1.0, x >= 0.0), (1.0 - abs(x)) * select(-1.0, 1.0, y >= 0.0)); }
    let q = vec3f(p.x, p.y, z);
    let r = length(q);
    return vec4f(q / r, 1.0 / (PI * r * r * r));
}
// One ray of a probe about normal n: the octahedral cell (i, j), jittered inside it, folded into n's hemisphere. w is the ray's weight.
fn probeRay(i : u32, j : u32, n : vec3f, seed : u32, frame : u32) -> vec4f {
    let jx = hash3(i, j, seed * 31u + frame * 7u + 1u);
    let jy = hash3(i, j, seed * 17u + frame * 13u + 2u);
    let o = octahedral((f32(i) + jx) / 8.0, (f32(j) + jy) / 8.0);
    var d = o.xyz;
    let dn = dot(d, n);
    if (dn < 0.0) { d = d - 2.0 * dn * n; }
    return vec4f(d, o.w);
}
// The light a ray from origin along d brings.
fn rayRadiance(origin : vec3f, d : vec3f) -> vec3f {
    let t = sdfTrace(origin, d, gi.trace.x);
    if (t < 0.0) { return gi.sky.xyz; }
    if (t < 0.001) { return vec3f(0.0); }
    return lookup(origin + d * t, d);
}
)WGSL";

// One workgroup relights one card pixel: its 64 threads are the 64 rays (one a thread, so the GPU is kept busy where one thread tracing
// 64 in turn left it waiting on its own chain of reads), reduced in shared memory. Only a slice of the cards is relit each frame, round
// robin. The cards are updated in place (a ray that reads a card another workgroup is rewriting sees the old or the new light, either
// of which is a frame of the right answer), so radIn is declared read-write here.
const char* kCardLight = R"WGSL(
var<workgroup> cardSum : array<vec3f, 64>;
var<workgroup> cardSun : array<vec2f, 64>;
// The lifted point of the card pixel and what rayStart asks of it: the same for the 64 rays, so one thread finds them.
var<workgroup> cardFrom : array<vec4f, 2>;

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg : vec3u, @builtin(local_invocation_index) lid : u32) {
    let slices = max(u32(gi.misc.x), 1u);
    let chunk = (gi.counts.y + slices - 1u) / slices;
    let settled = gi.origin.w >= 2;
    let start = select(0u, (u32(gi.origin.w) % slices) * chunk, settled);
    let end = select(gi.counts.y, min(start + chunk, gi.counts.y), settled);
    let p = start + wg.x + wg.y * 65535u;
    if (p >= end) { return; }
    let pix = cardPix[p];
    let depth16 = pix.x & 0xffffu;
    if (depth16 == 65535u) { if (lid == 0u) { radIn[p] = vec4f(0.0); } return; }
    let instance = pix.w >> 4u;
    // 0-5 the six cards, 6-11 the inner card behind each: laid out and measured as the one six before it.
    let slot = pix.w & 15u;
    let face = slot % 6u;
    let b = instBase(instance);
    let f = insts[b + 11u + slot];
    let idx = p - u32(f.z);
    let w = u32(f.x);
    let px = idx % w;
    let py = idx / w;
    let lmin = insts[b + 9u].xyz;
    let lmax = insts[b + 10u].xyz;
    let axis = face / 2u;
    let uv = faceAxes(face);
    var local = vec3f(0.0);
    local = setComp(local, uv.x, comp(lmin, uv.x) + (f32(px) + 0.5) / f.x * (comp(lmax, uv.x) - comp(lmin, uv.x)));
    local = setComp(local, uv.y, comp(lmin, uv.y) + (f32(py) + 0.5) / f.y * (comp(lmax, uv.y) - comp(lmin, uv.y)));
    let depth = f32(depth16) / 65534.0 * (comp(lmax, axis) - comp(lmin, axis));
    local = setComp(local, axis, select(comp(lmin, axis) + depth, comp(lmax, axis) - depth, face % 2u == 0u));
    let m0 = insts[b]; let m1 = insts[b + 1u]; let m2 = insts[b + 2u]; let m3 = insts[b + 3u];
    let pos = m0.xyz * local.x + m1.xyz * local.y + m2.xyz * local.z + m3.xyz;
    let scale = insts[b + 7u].w;
    let nl = unpackNormal(pix.x, pix.y);
    let n = normalize((m0.xyz * nl.x + m1.xyz * nl.y + m2.xyz * nl.z) / scale);
    if (lid == 0u) {
        let up = liftAt(pos, n);
        let base = clearOrigin(pos + n * up, false);
        cardFrom[0] = vec4f(base, up);
        cardFrom[1] = vec4f(originState(base, pos + n * up, up), 0.0, 0.0);
    }
    workgroupBarrier();
    let lift = cardFrom[0].w;
    let origin = cardFrom[0].xyz;
    let state = cardFrom[1].xy;
    let ray = probeRay(lid & 7u, lid >> 3u, n, p, u32(gi.origin.w));
    let d = ray.xyz;
    cardSum[lid] = rayRadiance(rayStart(pos, n, origin, lift, d, state), d) * (dot(d, n) * ray.w);
    // How much of the pixel the sun reaches, asked at 16 places (a 4 x 4 grid moved every relight): a pixel is a fifth of a metre and more,
    // and its middle alone makes it all lit or all dark. A place counts only if the middle sees it (y counts those): a pixel that runs on
    // under a wall has places in the sun outside a sealed room.
    var sun = vec2f(0.0);
    if (gi.sunDir.w > 0.5 && lid < 16u) {
        let ndl = dot(n, gi.sunDir.xyz);
        if (ndl > 0.0) {
            let su = (f32(lid & 3u) + hash3(p, lid, u32(gi.origin.w) * 2u + 1u)) * 0.25;
            let sv = (f32(lid >> 2u) + hash3(p, lid, u32(gi.origin.w) * 2u + 2u)) * 0.25;
            var at = local;
            at = setComp(at, uv.x, comp(lmin, uv.x) + (f32(px) + su) / f.x * (comp(lmax, uv.x) - comp(lmin, uv.x)));
            at = setComp(at, uv.y, comp(lmin, uv.y) + (f32(py) + sv) / f.y * (comp(lmax, uv.y) - comp(lmin, uv.y)));
            let place = m0.xyz * at.x + m1.xyz * at.y + m2.xyz * at.z + m3.xyz;
            let start = clearOrigin(place + n * lift, false);
            let across = start - origin;
            let span = length(across);
            if (span < 1e-4 || sdfTrace(origin, across / span, span) < 0.0) {
                sun = vec2f(select(0.0, ndl, sdfTrace(rayStart(place, n, start, lift, gi.sunDir.xyz, vec2f(select(0.0, 1.0, sdfClear(start)), 1.0)), gi.sunDir.xyz, gi.trace.x) < 0.0), 1.0);
            }
        }
    }
    cardSun[lid] = sun;
    workgroupBarrier();
    for (var s = 32u; s > 0u; s = s >> 1u) {
        if (lid < s) { cardSum[lid] = cardSum[lid] + cardSum[lid + s]; cardSun[lid] = cardSun[lid] + cardSun[lid + s]; }
        workgroupBarrier();
    }
    if (lid != 0u) { return; }
    let albedo = unpackColour(pix.y >> 8u);
    let emissive = unpackColour(pix.z) * insts[b + 9u].w;
    let direct = gi.sunRad.xyz * (cardSun[0].x / max(cardSun[0].y, 1.0)) + lightsDirect(pos, n, origin, lift, state);
    let now = albedo * (direct + cardSum[0] * (2.0 / 64.0)) + emissive;
    // A card is relit once in `slices` frames, so each relight carries that much more of the change.
    let blend = select(min(gi.trace.z * f32(slices), 1.0), 1.0, !settled);
    radIn[p] = vec4f(mix(radIn[p].xyz, now, blend), 1.0);
}
)WGSL";

const char* kSurface = R"WGSL(
fn decodeNormal(g : vec4f) -> vec3f {
    let f = g.rg * 2.0 - 1.0;
    var n = vec3f(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
    let k = clamp(-n.z, 0.0, 1.0);
    n = vec3f(n.x + select(k, -k, n.x >= 0.0), n.y + select(k, -k, n.y >= 0.0), n.z);
    return normalize(n);
}
fn viewDirection(p : vec3f) -> vec3f {
    if (frame.camera.w > 0.5) { return normalize(frame.camera.xyz - p); }
    return frame.camera.xyz;
}
// Perspective uses ray length. Orthographic rays are parallel and start on the camera plane.
fn surfaceEyeDepth(pos : vec3f, depth : f32) -> f32 {
    if (frame.camera.w > 0.5) { return length(pos - frame.camera.xyz); }
    let z = vec3f(frame.projection[0].z, frame.projection[1].z, frame.projection[2].z);
    return (depth - 0.5) / max(length(z), 1e-12);
}

// The normal of the surface at pixel t, where the G-buffer's own (n) may not be one: a pixel two surfaces share holds, multisampled and
// resolved, the mean of two octahedral codes, which is neither normal nor between them (a wall facing -z is a corner of the code's square)
// and turns with how much of the pixel each surface has. Such a pixel's normal is held by the pixels along the edge and by neither side.
fn steadyNormal(t : vec2i, size : vec2i, n : vec3f, eyeDistance : f32) -> vec3f {
    // In the open the pixel across the diagonal agrees, and that is the one read this costs.
    let across = textureLoad(gbuffer, min(t + vec2i(1), size - vec2i(1)), 0);
    if (across.a > 0.7 && abs(dot(decodeNormal(across), n)) > 0.9) { return n; }
    // Beside an edge three of the four pixels round it still agree; on one, two at most. What replaces it is the two sides', the nearer more.
    var agree = 0;
    var sum = vec3f(0.0);
    for (var k = 0; k < 4; k = k + 1) {
        let q = t + vec2i(select(0, select(-1, 1, k == 1), k < 2), select(0, select(-1, 1, k == 3), k >= 2));
        if (any(q < vec2i(0)) || any(q >= size)) { continue; }
        let depth = textureLoad(depthTex, q, 0);
        let g = textureLoad(gbuffer, q, 0);
        if (depth >= 1.0 || g.a <= 0.7) { continue; }
        let at = worldFromDepth((vec2f(q) + 0.5) / vec2f(size), depth);
        var m = decodeNormal(g);
        if (dot(m, viewDirection(at)) < 0.0) { m = -m; }
        if (dot(m, n) > 0.9) { agree = agree + 1; continue; }
        let off = (surfaceEyeDepth(at, depth) - eyeDistance) / (0.03 * max(abs(eyeDistance), 1.0));
        sum = sum + m / (1.0 + off * off);
    }
    let len = length(sum);
    if (agree >= 3 || len < 0.5) { return n; }
    return sum / len;
}
)WGSL";

// One workgroup is one probe: its 64 threads are the 64 rays, reduced to the vector V = 2/64 * sum(L d) per colour channel, with which
// the diffuse light for any normal n is max(V.n, 0) (exact for the probe's own normal, and linear in n around it).
const char* kProbe = R"WGSL(
@group(0) @binding(6) var depthTex : texture_depth_2d;
@group(0) @binding(7) var gbuffer : texture_2d<f32>;
@group(0) @binding(8) var probeOut : texture_storage_2d<rgba16float, write>;
@group(0) @binding(9) var probeHist : texture_2d<f32>;
@group(0) @binding(10) var probeGeo : texture_storage_2d<rgba32float, write>;

// A probe's normal in two numbers (octahedral), for the history: see where it is read.
fn packHistNormal(n : vec3f) -> vec2f {
    let p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
    if (n.z >= 0.0) { return p; }
    return (vec2f(1.0) - abs(p.yx)) * vec2f(select(-1.0, 1.0, p.x >= 0.0), select(-1.0, 1.0, p.y >= 0.0));
}
fn histNormal(x : f32, y : f32) -> vec3f {
    var n = vec3f(x, y, 1.0 - abs(x) - abs(y));
    let t = max(-n.z, 0.0);
    n.x = n.x + select(t, -t, n.x >= 0.0); n.y = n.y + select(t, -t, n.y >= 0.0);
    return normalize(n);
}
var<workgroup> shR : array<vec3f, 64>;
var<workgroup> shG : array<vec3f, 64>;
var<workgroup> shB : array<vec3f, 64>;
// What the 64 rays of a probe share, found by one thread: where it stands (w: 1 if there is a surface), which way it faces (w: the lift),
// the lifted point (w: its distance from the eye), and what rayStart asks of that point.
var<workgroup> probeFrom : array<vec4f, 4>;

@compute @workgroup_size(8, 8)
fn main(@builtin(workgroup_id) wg : vec3u, @builtin(local_invocation_id) lid3 : vec3u, @builtin(local_invocation_index) lid : u32) {
    if (lid == 0u) {
        let size = vec2i(textureDimensions(depthTex));
        let spacing = i32(gi.misc.z);
        let t = min(vec2i(wg.xy) * spacing + vec2i(spacing / 2), size - vec2i(1));
        let depth = textureLoad(depthTex, t, 0);
        let g = textureLoad(gbuffer, t, 0);
        probeFrom[0] = vec4f(0.0);
        probeFrom[1] = vec4f(0.0, 1.0, 0.0, 0.0);
        probeFrom[2] = vec4f(0.0);
        probeFrom[3] = vec4f(0.0);
        if (depth < 1.0 && g.a > 0.7) {
            var n = decodeNormal(g);
            let pos = worldFromDepth((vec2f(t) + 0.5) / vec2f(size), depth);
            if (dot(n, viewDirection(pos)) < 0.0) { n = -n; }
            let eye = surfaceEyeDepth(pos, depth);
            n = steadyNormal(t, size, n, eye);
            let up = liftAt(pos, n);
            let base = clearOrigin(pos + n * up, true);
            probeFrom[0] = vec4f(pos, 1.0);
            probeFrom[1] = vec4f(n, up);
            probeFrom[2] = vec4f(base, eye);
            probeFrom[3] = vec4f(originState(base, pos + n * up, up), 0.0, 0.0);
        }
    }
    workgroupBarrier();
    let valid = probeFrom[0].w > 0.5;
    var contribution = array<vec3f, 3>(vec3f(0.0), vec3f(0.0), vec3f(0.0));
    let eyeDistance = probeFrom[2].w;
    let probePos = probeFrom[0].xyz;
    let probeNormal = probeFrom[1].xyz;
    if (valid) {
        // One ray in `stride` of the 64 is traced this frame, the cells alternating like a checkerboard from frame to frame.
        let stride = max(u32(gi.misc.y), 1u);
        if (((lid3.x + lid3.y * 3u + u32(gi.origin.w)) % stride) == 0u) {
            let ray = probeRay(lid3.x, lid3.y, probeNormal, wg.x + wg.y * gi.counts.z, u32(gi.origin.w));
            let d = ray.xyz;
            let L = rayRadiance(rayStart(probePos, probeNormal, probeFrom[2].xyz, probeFrom[1].w, d, probeFrom[3].xy), d) * ray.w;
            contribution = array<vec3f, 3>(d * L.x * f32(stride), d * L.y * f32(stride), d * L.z * f32(stride));
        }
    }
    shR[lid] = contribution[0]; shG[lid] = contribution[1]; shB[lid] = contribution[2];
    workgroupBarrier();
    for (var s = 32u; s > 0u; s = s >> 1u) {
        if (lid < s) { shR[lid] = shR[lid] + shR[lid + s]; shG[lid] = shG[lid] + shG[lid + s]; shB[lid] = shB[lid] + shB[lid + s]; }
        workgroupBarrier();
    }
    if (lid == 0u) {
        let k = 2.0 / 64.0;
        var vr = shR[0] * k; var vg = shG[0] * k; var vb = shB[0] * k;
        let base = vec2i(i32(wg.x) * 3, i32(wg.y));
        // The last frames agree where the probe still looks at the same surface (its distance from the eye is the key, kept in w).
        // And the probes round it agree with it where they stand on the same surface (as far from the eye, facing the same way: the normal
        // is kept in the w of the other two texels). What is mixed in is the last frame of the nine, the middle one counting for most: 32
        // rays a frame toward a sun patch a few of them find is grain a probe wide, and the neighbours are the rays it did not trace.
        let hr = textureLoad(probeHist, base, 0);
        // A probe whose own last frame is of another surface (the camera moved and the tile now lies across an edge) still has the
        // neighbours that are on this one: without them it shows the 32 rays of one frame, a bright or a dark blob beside every moving edge.
        if (valid && gi.origin.w > 1) {
            var hR = vec3f(0.0); var hG = vec3f(0.0); var hB = vec3f(0.0); var hW = 0.0;
            for (var oy = -1; oy <= 1; oy = oy + 1) {
                for (var ox = -1; ox <= 1; ox = ox + 1) {
                    let tx = i32(wg.x) + ox; let ty = i32(wg.y) + oy;
                    if (tx < 0 || ty < 0 || tx >= i32(gi.counts.z) || ty >= i32(gi.counts.w)) { continue; }
                    let nb = vec2i(tx * 3, ty);
                    let r = textureLoad(probeHist, nb, 0);
                    let g2 = textureLoad(probeHist, nb + vec2i(1, 0), 0);
                    let b2 = textureLoad(probeHist, nb + vec2i(2, 0), 0);
                    if (r.w == 0.0 || abs(unpackSceneDepthMarker(r.w) - eyeDistance) > 0.03 * max(abs(eyeDistance), 1.0)) { continue; }
                    let facing = dot(histNormal(g2.w, b2.w), probeNormal);
                    if (facing < 0.95) { continue; }
                    let w = select(0.3, 1.0, ox == 0 && oy == 0);
                    hR = hR + r.xyz * w; hG = hG + g2.xyz * w; hB = hB + b2.xyz * w; hW = hW + w;
                }
            }
            // A probe that has not moved (the eye is where it was, to a five-hundredth of the distance) keeps five times the history: what is left of the
            // grain after the neighbours is blotches a few probes wide, which on a still wall read as dirt.
            let still = hr.w != 0.0 && abs(unpackSceneDepthMarker(hr.w) - eyeDistance) < 2e-3 * max(abs(eyeDistance), 1.0);
            let a = select(gi.trace.z, gi.trace.z * 0.2, still);
            // None agrees, the probe's own last frame among them (its normal changed: it stands on an edge), and there is nothing to mix.
            if (hW > 0.0) { vr = mix(hR / hW, vr, a); vg = mix(hG / hW, vg, a); vb = mix(hB / hW, vb, a); }
        }
        // Where the probe stands and which way it faces, for the pixels that take its light: stored once here, so that the apply does not read the
        // depth and the G-buffer and rebuild a world position for each probe it looks at, for every pixel.
        textureStore(probeGeo, vec2i(i32(wg.x) * 2, i32(wg.y)), vec4f(probePos, eyeDistance));
        textureStore(probeGeo, vec2i(i32(wg.x) * 2 + 1, i32(wg.y)), vec4f(probeNormal, select(0.0, 1.0, valid)));
        textureStore(probeOut, base, vec4f(vr, select(0.0, packSceneDepthMarker(eyeDistance), valid)));
        let packedN = packHistNormal(probeNormal);
        textureStore(probeOut, base + vec2i(1, 0), vec4f(vg, packedN.x));
        textureStore(probeOut, base + vec2i(2, 0), vec4f(vb, packedN.y));
    }
}
)WGSL";

const char* kApply = R"WGSL(
@group(0) @binding(6) var depthTex : texture_depth_2d;
@group(0) @binding(7) var gbuffer : texture_2d<f32>;
@group(0) @binding(8) var albedoTex : texture_2d<f32>;
@group(0) @binding(9) var probes : texture_2d<f32>;
@group(0) @binding(10) var sceneTex : texture_2d<f32>;
@group(0) @binding(11) var outTex : texture_storage_2d<rgba16float, write>;
@group(0) @binding(12) var probeGeo : texture_2d<f32>;

// What one probe says about the pixel at pos facing n: its light by the normal, and how much it should count (plane, then normal).
fn probeTerm(tile : vec2i, q : vec2f, radius : f32, pos : vec3f, n : vec3f, eye : f32, e : ptr<function, vec3f>, own : ptr<function, vec3f>, w : ptr<function, vec2f>) -> bool {
    let geo1 = textureLoad(probeGeo, vec2i(tile.x * 2 + 1, tile.y), 0);
    if (geo1.w < 0.5) { return false; }
    let d = abs(vec2f(tile) - q);
    let tent = max(1.0 - d.x / radius, 0.0) * max(1.0 - d.y / radius, 0.0);
    if (tent <= 0.0) { return false; }
    let geo0 = textureLoad(probeGeo, vec2i(tile.x * 2, tile.y), 0);
    let plane = abs(dot(n, geo0.xyz - pos)) / (0.02 * eye);
    let wPlane = tent / (1.0 + plane * plane);
    let wNormal = pow(max(dot(geo1.xyz, n), 0.0), 4.0);
    let base = vec2i(tile.x * 3, tile.y);
    let vr = textureLoad(probes, base, 0).xyz;
    let vg = textureLoad(probes, base + vec2i(1, 0), 0).xyz;
    let vb = textureLoad(probes, base + vec2i(2, 0), 0).xyz;
    *e = max(vec3f(dot(vr, n), dot(vg, n), dot(vb, n)), vec3f(0.0));
    // What the probe gets itself, for a pixel whose own normal no probe agrees with: a pixel on the edge two walls share, where the
    // resolved G-buffer holds a normal that is neither wall's and may face along both.
    *own = max(vec3f(dot(vr, geo1.xyz), dot(vg, geo1.xyz), dot(vb, geo1.xyz)), vec3f(0.0));
    // The less the probe faces the pixel's way, the more of what it gets itself: a pixel whose normal is wrong (see the probes) is not let
    // weigh the light by it.
    *e = mix(*own, *e, wNormal);
    *w = vec2f(wPlane * wNormal, wPlane);
    return true;
}

// RGB is the light from the nearby probes. Alpha holds the packed surface depth for the reduced-resolution pass.
fn irradiance(p : vec2i, size : vec2i, depth : f32, g : vec4f) -> vec4f {
    var n = decodeNormal(g);
    let pos = worldFromDepth((vec2f(p) + 0.5) / vec2f(size), depth);
    if (dot(n, viewDirection(pos)) < 0.0) { n = -n; }
    let eyeDepth = surfaceEyeDepth(pos, depth);
    n = steadyNormal(p, size, n, eyeDepth);
    let tiles = vec2i(gi.counts.zw);
    // The probes round the pixel: probe (tx, ty) stands at pixel (tx * spacing + spacing / 2, ...). The four nearest are asked first (a pixel
    // in the open has all it needs there); only where they are on another plane or face another way, as at the corner of two walls, are the
    // twelve beyond them.
    let spacing = i32(gi.misc.z);
    let q = (vec2f(p) - vec2f(f32(spacing / 2))) / f32(spacing);
    let q0 = vec2i(floor(q));
    let eye = max(abs(eyeDepth), 1.0);
    var E = vec3f(0.0);
    var total = 0.0;
    var Erelaxed = vec3f(0.0);
    var totalRelaxed = 0.0;
    // The four nearest with a bilinear weight, which is nothing at a tile's far edge: that the weights go to zero exactly where the set of
    // probes changes is what keeps the picture from showing the probe grid as squares. Only where those four are on another plane or face
    // another way (the corner of two walls) are the sixteen round them asked, with a wider tent.
    for (var k = 0; k < 4; k = k + 1) {
        let tile = q0 + vec2i(k & 1, k >> 1);
        if (any(tile < vec2i(0)) || any(tile >= tiles)) { continue; }
        var e = vec3f(0.0);
        var w = vec2f(0.0);
        var own = vec3f(0.0);
        if (!probeTerm(tile, q, 1.0, pos, n, eye, &e, &own, &w)) { continue; }
        E = E + e * w.x;
        total = total + w.x;
        Erelaxed = Erelaxed + own * w.y;
        totalRelaxed = totalRelaxed + w.y;
    }
    if (total <= 0.15) {
        E = vec3f(0.0);
        total = 0.0;
        Erelaxed = vec3f(0.0);
        totalRelaxed = 0.0;
        for (var k = 0; k < 16; k = k + 1) {
            let tile = q0 + vec2i(k & 3, k >> 2) - vec2i(1);
            if (any(tile < vec2i(0)) || any(tile >= tiles)) { continue; }
            var e = vec3f(0.0);
            var w = vec2f(0.0);
        var own = vec3f(0.0);
            if (!probeTerm(tile, q, 1.6, pos, n, eye, &e, &own, &w)) { continue; }
            E = E + e * w.x;
            total = total + w.x;
            Erelaxed = Erelaxed + own * w.y;
            totalRelaxed = totalRelaxed + w.y;
        }
    }
    if (total > 0.05) { E = E / total; } else if (totalRelaxed > 1e-5) { E = Erelaxed / totalRelaxed; } else { E = vec3f(0.0); }
    return vec4f(E, packSceneDepthMarker(eyeDepth));
}
)WGSL";

// The light added to every pixel, each asking the probes itself.
const char* kApplyFull = R"WGSL(
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id : vec3u) {
    let outputSize = vec2i(textureDimensions(outTex));
    let pixel = vec2i(id.xy);
    if (any(pixel >= outputSize)) { return; }
    let size = vec2i(textureDimensions(depthTex));
    let p = mapScreenTexel(pixel, outputSize, size);
    let scene = textureLoad(sceneTex, pixel, 0);
    let depth = textureLoad(depthTex, p, 0);
    let g = textureLoad(gbuffer, p, 0);
    let albedo = textureLoad(albedoTex, p, 0);
    if (depth >= 1.0 || g.a <= 0.7 || albedo.a <= 0.5) { textureStore(outTex, pixel, scene); return; }
    let E = irradiance(p, size, depth, g).rgb;
    textureStore(outTex, pixel, vec4f(scene.rgb + albedo.rgb * E * gi.sdf.w, scene.a));
}
)WGSL";

// The cheaper way, in two: one pixel in four asks the probes (this), and every pixel takes its light from the four of those round it (kComposite).
// Each gather texel holds light and packed surface depth. Zero alpha marks no surface.
const char* kGather = R"WGSL(
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id : vec3u) {
    let size = vec2i(textureDimensions(depthTex));
    let h = vec2i(id.xy);
    if (any(h >= vec2i(textureDimensions(outTex)))) { return; }
    let p = min(h * 2, size - vec2i(1));
    let depth = textureLoad(depthTex, p, 0);
    let g = textureLoad(gbuffer, p, 0);
    if (depth >= 1.0 || g.a <= 0.7) { textureStore(outTex, h, vec4f(0.0)); return; }
    textureStore(outTex, h, irradiance(p, size, depth, g));
}
)WGSL";

// Interpolate only when the contributing gathers belong to this surface.
// At boundaries, query the probes at the pixel instead of renormalizing an incomplete neighbourhood.
const char* kComposite = R"WGSL(
@group(0) @binding(13) var gathered : texture_2d<f32>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id : vec3u) {
    let outputSize = vec2i(textureDimensions(outTex));
    let pixel = vec2i(id.xy);
    if (any(pixel >= outputSize)) { return; }
    let size = vec2i(textureDimensions(depthTex));
    let p = mapScreenTexel(pixel, outputSize, size);
    let scene = textureLoad(sceneTex, pixel, 0);
    let depth = textureLoad(depthTex, p, 0);
    let g = textureLoad(gbuffer, p, 0);
    let albedo = textureLoad(albedoTex, p, 0);
    if (depth >= 1.0 || g.a <= 0.7 || albedo.a <= 0.5) { textureStore(outTex, pixel, scene); return; }
    let pos = worldFromDepth((vec2f(p) + 0.5) / vec2f(size), depth);
    let eye = surfaceEyeDepth(pos, depth);
    let normal = decodeNormal(g);
    let depthTolerance = 0.03 * max(abs(eye), 1.0);
    let hs = vec2i(textureDimensions(gathered));
    let q = vec2f(p) * 0.5;
    let q0 = vec2i(floor(q));
    let f = q - vec2f(q0);
    var E = vec3f(0.0);
    var allOnSurface = true;
    for (var k = 0; k < 4; k = k + 1) {
        let o = vec2i(k & 1, k >> 1);
        let w = select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1);
        if (w <= 0.0) { continue; }
        let sample = min(q0 + o, hs - vec2i(1));
        let v = textureLoad(gathered, sample, 0);
        if (v.a == 0.0 || abs(unpackSceneDepthMarker(v.a) - eye) >= depthTolerance) {
            allOnSurface = false;
            break;
        }
        let tap = sample * 2;
        if (any(tap != p)) {
            let adjacent = textureLoad(gbuffer, tap, 0);
            if (adjacent.a <= 0.7 || dot(normal, decodeNormal(adjacent)) < 0.9) {
                allOnSurface = false;
                break;
            }
        }
        E = E + v.rgb * w;
    }
    if (!allOnSurface) { E = irradiance(p, size, depth, g).rgb; }
    textureStore(outTex, pixel, vec4f(scene.rgb + albedo.rgb * E * gi.sdf.w, scene.a));
}
)WGSL";
#else
const char* kCommon = "";
const char* kCardLight = "";
const char* kSurface = "";
const char* kProbe = "";
const char* kApply = "";
const char* kApplyFull = "";
const char* kGather = "";
const char* kComposite = "";
#endif

/// The card relight writes the cards it reads (one buffer, updated in place): the common block declares them read-only.
std::string readWriteCards(std::string s) {
    const std::string from = "var<storage, read> radIn";
    const size_t at = s.find(from);
    if (at != std::string::npos) s.replace(at, from.size(), "var<storage, read_write> radIn");
    return s;
}

std::string join(const char* a, const char* b, const char* c = "") {
    return std::string(a) + b + c;
}

}  // namespace

DynamicGI::DynamicGI(GfxDevice& device, RenderContext& context) : device_(device), context_(context) {}

DynamicGI::~DynamicGI() {
    release();
}

void DynamicGI::release() {
    for (BufferHandle* b : {&params_, &sdf_, &instances_, &pixels_, &radiance_[0], &radiance_[1]}) {
        if (*b != BufferHandle::Invalid) device_.deleteBuffer(*b);
        *b = BufferHandle::Invalid;
    }
    for (TextureHandle& t : probes_) {
        if (t != TextureHandle::Invalid) device_.deleteTexture(t);
        t = TextureHandle::Invalid;
    }
    for (ComputeHandle* c : {&cardLight_, &probe_, &apply_, &gather_, &composite_}) {
        if (*c != ComputeHandle::Invalid) device_.deleteCompute(*c);
        *c = ComputeHandle::Invalid;
    }
    if (probeGeo_ != TextureHandle::Invalid) device_.deleteTexture(probeGeo_);
    probeGeo_ = TextureHandle::Invalid;
    probeTilesX_ = probeTilesY_ = 0;
    sdfBytes_ = instanceBytes_ = pixelBytes_ = radianceBytes_ = 0;
    uploadedVersion_ = 0;
    failed_ = false;
}

bool DynamicGI::ensure() {
    if (failed_) return false;
    if (!device_.supportsCompute()) return false;
    if (params_ == BufferHandle::Invalid) {
        params_ = device_.createBuffer({GfxBufferUsage::Uniform, sizeof(ParamsBlock), true}, GfxContent::transient(), nullptr);
        if (params_ == BufferHandle::Invalid) { failed_ = true; return false; }
    }
    const auto make = [&](ComputeHandle& handle, const std::string& source, const char* name) {
        if (handle != ComputeHandle::Invalid) return true;
        std::string log;
        handle = device_.createCompute(GfxComputeSource{GfxShaderLanguage::WGSL, source.c_str(), "main"}, &log);
        if (handle == ComputeHandle::Invalid) {
            ES_LOG_ERROR("DynamicGI: the {} kernel did not compile: {}", name, log);
            failed_ = true;
            return false;
        }
        return true;
    };
    const std::string common = join(kFrameConstantsWGSL, kCommon);
    const std::string surface = common + kPerspectiveSceneDepthWGSL + kSceneDepthWGSL + kPackedSceneDepthWGSL + kSurface;
    return make(cardLight_, readWriteCards(common + kCardLight), "card light") && make(probe_, surface + kProbe, "probe")
        && make(apply_, surface + kApply + kMapScreenTexelWGSL + kApplyFull, "apply")
        && make(gather_, surface + kApply + kGather, "gather")
        && make(composite_, surface + kApply + kMapScreenTexelWGSL + kComposite, "composite");
}

bool DynamicGI::upload() {
    DynamicGIScene& s = context_.dynamicGI().scene;
    if (s.header.size() < kHeaderSize || s.sdf.empty() || s.instances.empty() || s.pixels.empty()) return false;
    if (s.version == uploadedVersion_) return true;
    // A camera moved: only the range of the field that was rewritten goes over. The cards, the instances and the light the cards hold stay as they
    // are (a whole upload zeroes the light and starts the bounces again from the first, which a moving camera would see as a pop every step).
    if (!s.full && sdf_ != BufferHandle::Invalid && sdfBytes_ == std::max(static_cast<u32>(s.sdf.size() * 4), 16u) && s.dirtyEnd <= s.sdf.size()) {
        if (s.dirtyEnd > s.dirtyBegin) device_.updateBuffer(sdf_, s.dirtyBegin * 4u, s.sdf.data() + s.dirtyBegin, (s.dirtyEnd - s.dirtyBegin) * 4u);
        s.dirtyBegin = s.dirtyEnd = 0;
        uploadedVersion_ = s.version;
        return true;
    }
    const auto put = [&](BufferHandle& buffer, u32& have, const void* data, u32 bytes) {
        bytes = std::max(bytes, 16u);
        if (buffer == BufferHandle::Invalid || have != bytes) {
            if (buffer != BufferHandle::Invalid) device_.deleteBuffer(buffer);
            buffer = device_.createBuffer({GfxBufferUsage::Storage, bytes, false}, GfxContent::transient(), nullptr);
            have = bytes;
        }
        if (buffer == BufferHandle::Invalid) return false;
        device_.updateBuffer(buffer, 0, data, bytes);
        return true;
    };
    if (!put(sdf_, sdfBytes_, s.sdf.data(), static_cast<u32>(s.sdf.size() * 4)) ||
        !put(instances_, instanceBytes_, s.instances.data(), static_cast<u32>(s.instances.size() * 4)) ||
        !put(pixels_, pixelBytes_, s.pixels.data(), static_cast<u32>(s.pixels.size() * 4))) {
        ES_LOG_ERROR("DynamicGI: could not upload the scene");
        failed_ = true;
        return false;
    }
    pixelCount_ = static_cast<u32>(s.header[kPixels]);
    // The radiance the cards hold: 16 bytes a pixel, zeroed again on a new scene.
    const u32 radianceBytes = std::max(pixelCount_ * 16u, 16u);
    if (radianceBytes != radianceBytes_ || radiance_[0] == BufferHandle::Invalid) {
        if (radiance_[0] != BufferHandle::Invalid) device_.deleteBuffer(radiance_[0]);
        radiance_[0] = device_.createBuffer({GfxBufferUsage::Storage, radianceBytes, false}, GfxContent::transient(), nullptr);
        radianceBytes_ = radianceBytes;
        if (radiance_[0] == BufferHandle::Invalid) { failed_ = true; return false; }
    }
    std::vector<f32> zero(radianceBytes / 4, 0.0f);
    device_.updateBuffer(radiance_[0], 0, zero.data(), radianceBytes);
    frame_ = 0;
    uploadedVersion_ = s.version;
    s.full = false;
    s.dirtyBegin = s.dirtyEnd = 0;
    return true;
}

bool DynamicGI::ensureProbes(u32 tilesX, u32 tilesY) {
    if (probes_[0] != TextureHandle::Invalid && probeTilesX_ == tilesX && probeTilesY_ == tilesY) return true;
    for (TextureHandle& t : probes_) {
        if (t != TextureHandle::Invalid) device_.deleteTexture(t);
        t = TextureHandle::Invalid;
    }
    if (probeGeo_ != TextureHandle::Invalid) device_.deleteTexture(probeGeo_);
    probeGeo_ = TextureHandle::Invalid;
    TextureDesc desc;
    desc.width = tilesX * kProbeTexels;
    desc.height = tilesY;
    desc.format = GfxPixelFormat::RGBA16F;
    desc.minFilter = desc.magFilter = TextureFilter::Nearest;
    desc.storage = true;
    for (TextureHandle& t : probes_) t = device_.createTexture(desc, GfxContent::transient(), nullptr);
    // Where each probe stands and which way it faces: full floats, a position is more than a half can hold.
    TextureDesc geo;
    geo.width = tilesX * 2;
    geo.height = tilesY;
    geo.format = GfxPixelFormat::RGBA32F;
    geo.minFilter = geo.magFilter = TextureFilter::Nearest;
    geo.storage = true;
    probeGeo_ = device_.createTexture(geo, GfxContent::transient(), nullptr);
    if (probes_[0] == TextureHandle::Invalid || probes_[1] == TextureHandle::Invalid || probeGeo_ == TextureHandle::Invalid) {
        ES_LOG_ERROR("DynamicGI: could not allocate the probes");
        return false;
    }
    probeTilesX_ = tilesX;
    probeTilesY_ = tilesY;
    return true;
}

rg::ResourceId DynamicGI::declare(rg::RenderGraph& graph, rg::ResourceId input, rg::ResourceId scene, const DynamicGIParams& params) {
    if (context_.dynamicGI().scene.header.empty()) {
        if (uploadedVersion_ != 0) release();
        return input;
    }
    if (!ensure() || input == rg::kNoResource || scene == rg::kNoResource) return input;
    if (!upload()) return input;
    if (params.skip & 8u) return input;  // measuring: nothing declared at all
    const auto [width, height] = graph.extentOf(scene);
    const u32 probeRows = std::clamp(params.probeRows, 8u, 90u);
    const u32 rows = std::max(static_cast<u32>(static_cast<f32>(probeRows) * std::clamp(params.probeDensity, 0.25f, 1.0f) + 0.5f), 8u);
    probeSpacing_ = params.probeSpacing > 0 ? std::clamp(params.probeSpacing, 4u, 64u)
                                            : std::clamp(((height + rows - 1) / rows + 1) / 2 * 2, 8u, 48u);
    const u32 tilesX = (width + probeSpacing_ - 1) / probeSpacing_, tilesY = (height + probeSpacing_ - 1) / probeSpacing_;
    if (!ensureProbes(tilesX, tilesY)) return input;

    rg::TargetDesc token;
    token.width = 1;
    token.height = 1;
    token.format = GfxPixelFormat::RGBA8;
    token.storage = true;
    token.linearFilter = false;
    const DynamicGIParams p = params;

    // The frame's constants for every pass: the scene's header and the effect's parameters.
    const auto writeParams = [this, p]() {
        const DynamicGIScene& s = context_.dynamicGI().scene;
        const std::vector<f32>& h = s.header;
        ParamsBlock b{};
        const u32 levels = std::clamp(static_cast<u32>(h[kLevels]), 1u, kMaxLevels);
        const u32 lights = std::min(static_cast<u32>(h[kLights]), kMaxLights);
        b.sdf[0] = static_cast<f32>(levels); b.sdf[1] = static_cast<f32>(lights); b.sdf[3] = p.intensity;
        b.origin[3] = static_cast<i32>(frame_);
        // Level 0 is the header's own fields; its field starts the buffer and its owner words follow it.
        const u32 dim0 = static_cast<u32>(h[kDim]);
        b.levelA[0][0] = static_cast<i32>(h[kOriginX]); b.levelA[0][1] = static_cast<i32>(h[kOriginY]); b.levelA[0][2] = static_cast<i32>(h[kOriginZ]);
        b.levelA[0][3] = static_cast<i32>(dim0);
        b.levelB[0][0] = h[kCell]; b.levelB[0][1] = h[kReach];
        b.levelC[0][0] = 0; b.levelC[0][1] = dim0 * dim0 * dim0;
        for (u32 k = 1; k < levels; ++k) {
            const u32 at = kLevelBlock + (k - 1) * 8;
            b.levelA[k][0] = static_cast<i32>(h[at + 2]); b.levelA[k][1] = static_cast<i32>(h[at + 3]); b.levelA[k][2] = static_cast<i32>(h[at + 4]);
            b.levelA[k][3] = static_cast<i32>(h[at]);
            b.levelB[k][0] = h[at + 1]; b.levelB[k][1] = h[at + 5];
            b.levelC[k][0] = static_cast<u32>(h[at + 6]); b.levelC[k][1] = static_cast<u32>(h[at + 7]);
        }
        for (u32 i = 0; i < lights; ++i) {
            for (u32 v = 0; v < 4; ++v) for (u32 c = 0; c < 4; ++c) b.lights[i * 4 + v][c] = h[kLightBlock + i * kLightFloats + v * 4 + c];
        }
        b.counts[0] = static_cast<u32>(h[kInstances]); b.counts[1] = static_cast<u32>(h[kPixels]);
        b.counts[2] = probeTilesX_; b.counts[3] = probeTilesY_;
        b.sunDir[0] = h[kSunX]; b.sunDir[1] = h[kSunY]; b.sunDir[2] = h[kSunZ]; b.sunDir[3] = h[kSunOn];
        b.sunRad[0] = h[kSunR]; b.sunRad[1] = h[kSunG]; b.sunRad[2] = h[kSunB]; b.sunRad[3] = h[kBias];
        b.trace[0] = h[kRange]; b.trace[1] = h[kTolerance]; b.trace[2] = std::clamp(p.blend, 0.01f, 1.0f); b.trace[3] = h[kHit];
        b.sky[0] = h[kSkyR]; b.sky[1] = h[kSkyG]; b.sky[2] = h[kSkyB];
        b.misc[0] = static_cast<f32>(std::clamp(p.cardSlices, 1u, 4096u)); b.misc[1] = static_cast<f32>(std::clamp(p.probeStride, 1u, 8u));
        b.misc[2] = static_cast<f32>(probeSpacing_);
        b.misc[3] = h.size() > kGrowth ? h[kGrowth] : 0.0f;
        device_.updateBuffer(params_, 0, &b, sizeof(b));
    };

    const rg::ResourceId lit = graph.createTarget(token);
    {
        rg::PassDesc pass;
        pass.name = "dgi_cards";
        pass.compute = true;
        pass.dependencies = {scene};
        pass.write = lit;
        pass.execute = [this, writeParams, p](const rg::PassContext&) {
            writeParams();
            const GfxComputeBinding bindings[6] = {
                GfxComputeBinding::uniform(0, context_.frameUbo()),
                GfxComputeBinding::uniform(1, params_),
                GfxComputeBinding::storageRead(2, sdf_),
                GfxComputeBinding::storageRead(3, instances_),
                GfxComputeBinding::storageRead(4, pixels_),
                GfxComputeBinding::storage(5, radiance_[0]),
            };
            // One workgroup a card pixel to relight: all of them for the first frames, then one slice of them.
            const u32 slices = std::clamp(p.cardSlices, 1u, 4096u);
            const u32 chunk = (pixelCount_ + slices - 1) / slices;
            const u32 active = frame_ < 2 ? pixelCount_ : chunk;
            auto& stats = context_.dynamicGI().stats;
            stats.cardPixels = static_cast<f32>(pixelCount_);
            stats.cardPixelsRelit = (p.skip & 1u) ? 0.0f : static_cast<f32>(active);
            // 64 of the hemisphere; under a sun, 16 more toward it and the 16 short ones that ask whether the pixel's middle sees where each starts.
            const std::vector<f32>& head = context_.dynamicGI().scene.header;
            stats.cardRays = stats.cardPixelsRelit * (head.size() > kSunOn && head[kSunOn] > 0.5f ? 96.0f : 64.0f);
            if (active == 0 || (p.skip & 1u)) return;
            device_.dispatchCompute(cardLight_, bindings, 6, std::min(active, 65535u), (active + 65534u) / 65535u);
        };
        graph.addPass(std::move(pass));
    }

    const rg::ResourceId probed = graph.createTarget(token);
    {
        rg::PassDesc pass;
        pass.name = "dgi_probes";
        pass.compute = true;
        pass.dependencies = {scene, lit};
        pass.write = probed;
        pass.execute = [this, &graph, scene, p](const rg::PassContext&) {
            auto& stats = context_.dynamicGI().stats;
            stats.probes = static_cast<f32>(probeTilesX_ * probeTilesY_);
            stats.probeSpacing = static_cast<f32>(probeSpacing_);
            stats.probeRays = (p.skip & 2u) ? 0.0f : stats.probes * 64.0f / static_cast<f32>(std::max(p.probeStride, 1u));
            if (p.skip & 2u) return;
            const TextureHandle depth = graph.depthTextureOf(scene);
            const TextureHandle gbuffer = graph.gbufferTextureOf(scene);
            if (depth == TextureHandle::Invalid || gbuffer == TextureHandle::Invalid) return;
            // The cards were just written into the buffer the next frame reads: the probes see this frame's lighting.
            const BufferHandle cards = radiance_[0];
            const u32 cur = frame_ & 1u;
            const GfxComputeBinding bindings[11] = {
                GfxComputeBinding::uniform(0, context_.frameUbo()),
                GfxComputeBinding::uniform(1, params_),
                GfxComputeBinding::storageRead(2, sdf_),
                GfxComputeBinding::storageRead(3, instances_),
                GfxComputeBinding::storageRead(4, pixels_),
                GfxComputeBinding::storageRead(5, cards),
                GfxComputeBinding::depth(6, depth),
                GfxComputeBinding::sampled(7, gbuffer),
                GfxComputeBinding::storageTexture(8, probes_[cur]),
                GfxComputeBinding::sampled(9, probes_[cur ^ 1u]),
                GfxComputeBinding::storageTexture(10, probeGeo_),
            };
            device_.dispatchCompute(probe_, bindings, 11, probeTilesX_, probeTilesY_);
        };
        graph.addPass(std::move(pass));
    }

    if (params.skip & 16u) return input;  // measuring: the cards and the probes, and no apply pass nor the target it writes
    // Half resolution: the probes are asked by one pixel in four, into a target half the picture a side, and the pass below spreads it.
    rg::ResourceId gathered = rg::kNoResource;
    if (params.halfRes) {
        rg::TargetDesc half;
        half.width = (width + 1) / 2;
        half.height = (height + 1) / 2;
        half.format = GfxPixelFormat::RGBA16F;
        half.storage = true;
        half.linearFilter = false;
        gathered = graph.createTarget(half);
        rg::PassDesc pass;
        pass.name = "dgi_gather";
        pass.compute = true;
        pass.dependencies = {scene, probed};
        pass.write = gathered;
        pass.execute = [this, &graph, scene, p](const rg::PassContext& ctx) {
            if (p.skip & 4u) return;
            const TextureHandle depth = graph.depthTextureOf(scene);
            const TextureHandle gbuffer = graph.gbufferTextureOf(scene);
            if (depth == TextureHandle::Invalid || gbuffer == TextureHandle::Invalid || ctx.output == TextureHandle::Invalid) return;
            const GfxComputeBinding bindings[11] = {
                GfxComputeBinding::uniform(0, context_.frameUbo()),
                GfxComputeBinding::uniform(1, params_),
                GfxComputeBinding::storageRead(2, sdf_),
                GfxComputeBinding::storageRead(3, instances_),
                GfxComputeBinding::storageRead(4, pixels_),
                GfxComputeBinding::storageRead(5, radiance_[0]),
                GfxComputeBinding::depth(6, depth),
                GfxComputeBinding::sampled(7, gbuffer),
                GfxComputeBinding::sampled(9, probes_[frame_ & 1u]),
                GfxComputeBinding::storageTexture(11, ctx.output),
                GfxComputeBinding::sampled(12, probeGeo_),
            };
            device_.dispatchCompute(gather_, bindings, 11, (ctx.width + 7) / 8, (ctx.height + 7) / 8);
        };
        graph.addPass(std::move(pass));
    }
    rg::TargetDesc full;
    // Probes and depth follow the scene; the colour may already have been upscaled.
    const auto [colourWidth, colourHeight] = graph.extentOf(input);
    full.width = colourWidth;
    full.height = colourHeight;
    full.format = GfxPixelFormat::RGBA16F;
    full.storage = true;
    full.linearFilter = true;
    const rg::ResourceId result = graph.createTarget(full);
    {
        rg::PassDesc pass;
        pass.name = "dgi_apply";
        pass.compute = true;
        pass.reads = gathered != rg::kNoResource ? std::vector<rg::ResourceId>{input, gathered} : std::vector<rg::ResourceId>{input};
        pass.dependencies = {scene, probed};
        pass.write = result;
        pass.execute = [this, &graph, scene, p, width, height, gathered](const rg::PassContext& ctx) {
            // A pixel reads the scene, the depth, the G-buffer and the albedo, and from each of the four nearest probes two geometry texels and three of light.
            auto& stats = context_.dynamicGI().stats;
            const f32 applyPixels = static_cast<f32>(ctx.width) * static_cast<f32>(ctx.height);
            stats.applyPixels = (p.skip & 4u) ? 0.0f : applyPixels;
            // Half-resolution interpolation averages 2.25 covered taps per scene pixel, with up to one normal read per non-centre tap.
            // The gather reads depth, normal and the nearby normal for steadyNormal.
            // Charge the gather across the actual output size; the additional probe lookup at depth edges is data dependent.
            const auto [gatherWidth, gatherHeight] = graph.extentOf(gathered);
            const f32 gatherPixels = static_cast<f32>(gatherWidth) * static_cast<f32>(gatherHeight);
            stats.applyLoadsPerPixel = p.halfRes
                ? 4.0f + 3.5f + (3.0f + 4.0f * 5.0f) * gatherPixels / applyPixels : 5.0f + 4.0f * 5.0f;
            stats.width = static_cast<f32>(ctx.width);
            stats.height = static_cast<f32>(ctx.height);
            stats.forcedAttachmentBytes = static_cast<f32>(width) * static_cast<f32>(height) * 12.0f;
            stats.residentBytes = static_cast<f32>(sdfBytes_ + instanceBytes_ + pixelBytes_ + radianceBytes_)
                                    + static_cast<f32>(probeTilesX_) * static_cast<f32>(probeTilesY_) * (3.0f * 8.0f * 2.0f + 2.0f * 16.0f);
            const DynamicGIScene& sc = context_.dynamicGI().scene;
            stats.levels = sc.header.size() > kLevels ? sc.header[kLevels] : 0.0f;
            stats.lights = sc.header.size() > kLights ? sc.header[kLights] : 0.0f;
            stats.instances = sc.header.size() > kInstances ? sc.header[kInstances] : 0.0f;
            stats.frame = static_cast<f32>(frame_);
            if (p.skip & 4u) { ++frame_; return; }
            const TextureHandle depth = graph.depthTextureOf(scene);
            const TextureHandle gbuffer = graph.gbufferTextureOf(scene);
            const TextureHandle albedo = graph.albedoTextureOf(scene);
            if (depth == TextureHandle::Invalid || gbuffer == TextureHandle::Invalid || albedo == TextureHandle::Invalid
                || ctx.output == TextureHandle::Invalid) return;
            const TextureHandle half = p.halfRes ? ctx.input(1) : TextureHandle::Invalid;
            if (p.halfRes && half == TextureHandle::Invalid) return;
            const u32 cur = frame_ & 1u;
            const GfxComputeBinding bindings[14] = {
                GfxComputeBinding::uniform(0, context_.frameUbo()),
                GfxComputeBinding::uniform(1, params_),
                GfxComputeBinding::storageRead(2, sdf_),
                GfxComputeBinding::storageRead(3, instances_),
                GfxComputeBinding::storageRead(4, pixels_),
                GfxComputeBinding::storageRead(5, radiance_[0]),
                GfxComputeBinding::depth(6, depth),
                GfxComputeBinding::sampled(7, gbuffer),
                GfxComputeBinding::sampled(8, albedo),
                GfxComputeBinding::sampled(9, probes_[cur]),
                GfxComputeBinding::sampled(10, ctx.input(0)),
                GfxComputeBinding::storageTexture(11, ctx.output),
                GfxComputeBinding::sampled(12, probeGeo_),
                GfxComputeBinding::sampled(13, half),
            };
            device_.dispatchCompute(p.halfRes ? composite_ : apply_, bindings, p.halfRes ? 14 : 13,
                                    (ctx.width + 7) / 8, (ctx.height + 7) / 8);
            ++frame_;
        };
        graph.addPass(std::move(pass));
    }
    return result;
}

}  // namespace esengine
