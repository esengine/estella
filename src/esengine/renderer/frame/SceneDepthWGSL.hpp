// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

namespace esengine {

// The frame's inverse projection uses WebGPU's [0, 1] clip depth. Near the
// clear value, combine the far-plane columns before applying the depth delta
// so rounding in the inverse projection does not erase the remaining distance.
inline constexpr char kSceneDepthWGSL[] = R"WGSL(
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
