// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

namespace esengine {

// The frame's inverse projection uses WebGPU's [0, 1] clip depth. Near the
// clear value, combine the far-plane columns before applying the depth delta
// so rounding in the inverse projection does not erase the remaining distance.
inline constexpr char kSceneDepthWGSL[] = R"WGSL(
fn sceneClipNearZ() -> f32 { return 0.0; }

fn sceneDepthFromClip(clip : vec4f) -> f32 { return clip.z / clip.w; }

fn sceneViewDepth(uv : vec2f, depth : f32) -> f32 {
    let xy = uv * 2.0 - 1.0;
    let inv = frame.inverseViewProjection;
    let row = vec4f(inv[0].w, inv[1].w, inv[2].w, inv[3].w);
    if (frame.camera.w > 0.5 && depth >= 1.0 - 1.0 / 1048576.0) {
        return 1.0 / (dot(row.xy, xy) + (row.z + row.w) - row.z * (1.0 - depth));
    }
    return 1.0 / dot(row, vec4f(xy, depth, 1.0));
}

fn worldFromDepth(uv : vec2f, depth : f32) -> vec3f {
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
