// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

namespace esengine {

// Binding 0 is shared by scene shaders and compute passes that read scene depth.
inline constexpr char kFrameConstantsWGSL[] = R"WGSL(
struct FrameConstants {
    projection : mat4x4f,
    camera : vec4f,
    inverseViewProjection : mat4x4f,
    renderOrigin : vec4f,
    raster : vec4f,
    sceneDistanceFogRange : vec4f,
    sceneDistanceFogColor : vec4f,
    sceneDistanceFogRect : vec4f,
    perspectiveClipPlanes : vec4f,
    renderOriginLow : vec4f,
    sceneCamera : vec4f,
    heightFogSun : vec4f,
    heightFogTint : vec4f,
    heightFogAir : vec4f,
    heightFogClear : vec4f,
};
@group(0) @binding(0) var<uniform> frame : FrameConstants;
)WGSL";

// The signed square root preserves depth precision in half-float histories and reserves zero for no surface.
inline constexpr char kPackedSceneDepthWGSL[] = R"WGSL(
fn packSceneDepthMarker(depth : f32) -> f32 {
    return select(1.0, -1.0, depth < 0.0) * sqrt(abs(depth) + 1.0);
}
fn unpackSceneDepthMarker(marker : f32) -> f32 {
    return sign(marker) * (marker * marker - 1.0);
}
)WGSL";

// Perspective depth can also be read by a compute pass using a previous view.
inline constexpr char kPerspectiveSceneDepthWGSL[] = R"WGSL(

// Logarithmic depth encodes axial distance. Clip planes must have 0 < near < far.
fn sceneLogDepth(viewDepth : f32, clipPlanes : vec2f) -> f32 {
    let nearLog = log2(clipPlanes.x);
    let span = log2(clipPlanes.y) - nearLog;
    return clamp((log2(max(viewDepth, clipPlanes.x)) - nearLog) / span, 0.0, 1.0);
}

fn sceneViewDepthFromLogDepth(depth : f32, clipPlanes : vec2f) -> f32 {
    return exp2(mix(log2(clipPlanes.x), log2(clipPlanes.y), depth));
}

// Keep the depth clear value exclusive to empty space.
// A prepass with explicit fragment depth must add its bias after encoding.
fn sceneLogDepthForRaster(viewDepth : f32, clipPlanes : vec2f, prepass : bool) -> f32 {
    if (viewDepth >= clipPlanes.y) { return 1.0; }
    let quantum = 1.0 / 16777216.0;
    let depth = min(sceneLogDepth(viewDepth, clipPlanes), 1.0 - quantum);
    return min(depth + select(0.0, 2.0 * quantum, prepass), 1.0);
}

// Solve the clip X, Y and W equations for a perspective ray with W = 1.
// These rows do not depend on the near and far planes or the eye's translation.
fn scenePerspectiveRay(projection : mat4x4f, uv : vec2f) -> vec3f {
    let p = projection;
    let x = vec3f(p[0].x, p[1].x, p[2].x);
    let y = vec3f(p[0].y, p[1].y, p[2].y);
    let w = vec3f(p[0].w, p[1].w, p[2].w);
    let rayX = cross(y, w);
    let ndc = uv * 2.0 - 1.0;
    return (rayX * ndc.x + cross(w, x) * ndc.y + cross(x, y)) / dot(x, rayX);
}

fn scenePerspectiveDepthToView(depth : f32, planes : vec3f) -> f32 {
    if (depth == 0.0) { return planes.x; }
    if (depth == 1.0) { return planes.y; }
    if (planes.z > 0.5) { return sceneViewDepthFromLogDepth(depth, planes.xy); }
    // Reciprocal axial distance varies linearly with window depth.
    return 1.0 / ((1.0 - depth) / planes.x + depth / planes.y);
}
)WGSL";

// The frame's inverse projection uses WebGPU's [0, 1] clip depth. Near the
// clear value, combine the far-plane columns before applying the depth delta
// so rounding in the inverse projection does not erase the remaining distance.
inline constexpr char kSceneDepthWGSL[] = R"WGSL(
fn sceneClipNearZ() -> f32 { return 0.0; }

// Cancel the instance translation against the eye before adding small local
// offsets. Project as a direction. sceneDepthRasterClip restores the Z offset.
fn sceneMeshClip(model : mat4x4f, local : vec3f, world : vec4f) -> vec4f {
    if (frame.perspectiveClipPlanes.w <= 0.0) { return frame.projection * world; }
    let origin = model[3].xyz - frame.camera.xyz;
    let offset = origin + (model * vec4f(local, 0.0)).xyz;
    return frame.projection * vec4f(offset, 0.0);
}

fn sceneDepthRasterClip(clip : vec4f) -> vec4f {
    let planes = frame.perspectiveClipPlanes;
    if (planes.z > 0.5) {
        // Logarithmic depth clips the far plane in the fragment stage.
        return vec4f(clip.xy, 0.5 * (clip.w - planes.x), clip.w);
    }
    if (planes.w > 0.0) {
        return vec4f(clip.xy, clip.w - (planes.y - clip.w) * planes.w, clip.w);
    }
    return clip;
}

fn sceneDepthFromClip(clip : vec4f) -> f32 { return clip.z / clip.w; }

fn perspectiveRayPerViewDepth(uv : vec2f) -> vec3f {
    return scenePerspectiveRay(frame.projection, uv);
}

fn worldFromPerspectiveViewDepth(uv : vec2f, viewDepth : f32) -> vec3f {
    return frame.camera.xyz + perspectiveRayPerViewDepth(uv) * viewDepth;
}

fn scenePerspectiveBoundaryDepth(depth : f32) -> f32 {
    if (frame.camera.w <= 0.5) { return 0.0; }
    if (depth == 0.0) { return frame.perspectiveClipPlanes.x; }
    if (depth == 1.0) { return frame.perspectiveClipPlanes.y; }
    return 0.0;
}

fn sceneAuthoredPerspectiveViewDepth(depth : f32) -> f32 {
    let planes = frame.perspectiveClipPlanes.xyz;
    if (frame.camera.w <= 0.5 || planes.x <= 0.0 || planes.y <= planes.x || depth < 0.0 || depth > 1.0) { return 0.0; }
    return scenePerspectiveDepthToView(depth, planes);
}

fn sceneViewDepth(uv : vec2f, depth : f32) -> f32 {
    let viewDepth = sceneAuthoredPerspectiveViewDepth(depth);
    if (viewDepth > 0.0) { return viewDepth; }
    let xy = uv * 2.0 - 1.0;
    let inv = frame.inverseViewProjection;
    let row = vec4f(inv[0].w, inv[1].w, inv[2].w, inv[3].w);
    if (frame.camera.w > 0.5 && depth >= 1.0 - 1.0 / 1048576.0) {
        return 1.0 / (dot(row.xy, xy) + (row.z + row.w) - row.z * (1.0 - depth));
    }
    return 1.0 / dot(row, vec4f(xy, depth, 1.0));
}

fn worldFromDepth(uv : vec2f, depth : f32) -> vec3f {
    let viewDepth = sceneAuthoredPerspectiveViewDepth(depth);
    if (viewDepth > 0.0) { return worldFromPerspectiveViewDepth(uv, viewDepth); }
    let clip = vec4f(uv * 2.0 - 1.0, depth, 1.0);
    let inv = frame.inverseViewProjection;
    if (frame.camera.w > 0.5 && depth >= 1.0 - 1.0 / 1048576.0) {
        let ray = inv[0] * clip.x + inv[1] * clip.y + (inv[2] + inv[3]);
        let point = ray - inv[2] * (1.0 - depth);
        return point.xyz / point.w;
    }
    let world = inv * clip;
    return world.xyz / world.w;
}
)WGSL";

} // namespace esengine
