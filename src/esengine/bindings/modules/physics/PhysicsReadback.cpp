// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PhysicsReadback.cpp
 * @brief   How many bytes each readback getter published (the `@heapreturn` sizes).
 *
 * A native host copies module-owned buffers into the SDK's heap; a count times an
 * assumed stride would over-read when the transform buffer skips disabled bodies.
 */
#include "./PhysicsContext.hpp"
#include "./PhysicsBindings.hpp"

namespace {
size_t floatBytes(const std::vector<float>& buffer) {
    return buffer.size() * sizeof(float);
}
}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE size_t physics_dynamicBodyTransformsBytes() {
    return floatBytes(g_ctx.dynamicTransformBuffer);
}

EMSCRIPTEN_KEEPALIVE size_t physics_interpolatedTransformsBytes() {
    return floatBytes(g_ctx.poseInterpolated);
}

EMSCRIPTEN_KEEPALIVE size_t physics_collisionEnterBytes() {
    return floatBytes(g_ctx.collisionEnterBuffer);
}

EMSCRIPTEN_KEEPALIVE size_t physics_collisionExitBytes() {
    return floatBytes(g_ctx.collisionExitBuffer);
}

EMSCRIPTEN_KEEPALIVE size_t physics_sensorEnterBytes() {
    return floatBytes(g_ctx.sensorEnterBuffer);
}

EMSCRIPTEN_KEEPALIVE size_t physics_sensorExitBytes() {
    return floatBytes(g_ctx.sensorExitBuffer);
}

EMSCRIPTEN_KEEPALIVE size_t physics_hitEventBytes() {
    return floatBytes(g_ctx.hitEventBuffer);
}

EMSCRIPTEN_KEEPALIVE size_t physics_raycastBytes() {
    return floatBytes(g_raycastBuffer);
}

EMSCRIPTEN_KEEPALIVE size_t physics_overlapBytes() {
    return floatBytes(g_overlapBuffer);
}

EMSCRIPTEN_KEEPALIVE size_t physics_shapeCastBytes() {
    return floatBytes(g_shapeCastBuffer);
}

// The character mover writes a fixed-size record, so its whole extent is always live.
EMSCRIPTEN_KEEPALIVE size_t physics_moveCharacterBytes() {
    return (11 + 4 * 3) * sizeof(float);
}

}  // extern "C"
