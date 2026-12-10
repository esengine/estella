// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    UIHitTestSystem.hpp
 * @brief   Pure geometric helpers used by UISystem hit-test
 * @details State and update entry point moved to UISystem (UISystem.hpp).
 *          This header only exposes the reusable inline math helpers.
 */
#pragma once

#include "../ecs/Registry.hpp"
#include "../ecs/components/Transform.hpp"
#include "../ecs/components/Hierarchy.hpp"
#include "../ecs/components/UINode.hpp"
#include "../ecs/components/UIMask.hpp"
#include "../ecs/FlatGeometry.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

namespace esengine::ecs {

inline f32 quaternionToAngle2D(f32 rz, f32 rw) {
    return 2.0f * std::atan2(rz, rw);
}

inline bool pointInLocalBox(f64 x, f64 y, f32 width, f32 height, f32 pivotX, f32 pivotY) {
    const f64 x0 = -width * pivotX, x1 = width * (1.0f - pivotX);
    const f64 y0 = -height * pivotY, y1 = height * (1.0f - pivotY);
    return x >= std::min(x0, x1) && x <= std::max(x0, x1)
        && y >= std::min(y0, y1) && y <= std::max(y0, y1);
}

inline bool pointInOBB(
    f64 px, f64 py,
    f64 worldX, f64 worldY,
    f32 worldW, f32 worldH,
    f32 pivotX, f32 pivotY,
    f32 rotationZ, f32 rotationW
) {
    if (worldW == 0.0f || worldH == 0.0f) return false;
    const f32 angle = quaternionToAngle2D(rotationZ, rotationW);
    const f64 sinA = std::sin(-angle), cosA = std::cos(-angle);
    const f64 dx = px - worldX, dy = py - worldY;
    return pointInLocalBox(dx * cosA - dy * sinA, dx * sinA + dy * cosA,
                           worldW, worldH, pivotX, pivotY);
}

/**
 * A pointer, as the ray it is rather than a point on one plane. Orthographically
 * every plane the ray crosses gives the same x/y, so the flat case is this one's
 * degenerate form; under perspective they differ, and a point cannot serve.
 */
struct PickRay {
    glm::dvec3 origin{0.0, 0.0, 0.0};
    glm::vec3 dir{0.0f, 0.0f, -1.0f};
    f32 maxDistance = std::numeric_limits<f32>::infinity();
};

/**
 * Where @p ray crosses the plane z = @p planeZ, and how far along the ray that
 * is. False when the two are parallel: a plane seen exactly edge-on is a plane
 * the pointer never reaches, and answering with a position would invent one.
 */
inline bool rayHitsPlaneZ(const PickRay& ray, f64 planeZ, f64& outX, f64& outY, f64& outT) {
    // The plane has an exact axis normal, so its denominator has no cancellation.
    if (ray.dir.z == 0.0f || !std::isfinite(ray.dir.z)) return false;
    const glm::dvec3 origin(ray.origin), dir(ray.dir);
    const f64 t = (planeZ - origin.z) / dir.z;
    constexpr f64 limit = std::numeric_limits<f32>::max();
    if (!(t >= 0.0 && t <= static_cast<f64>(ray.maxDistance) && t <= limit)) return false;
    const f64 x = origin.x + dir.x * t;
    const f64 y = origin.y + dir.y * t;
    if (!(std::abs(x) <= limit && std::abs(y) <= limit)) return false;
    outX = x;
    outY = y;
    outT = t;
    return true;
}

inline f64 rotationComponentRoundoff(const glm::dvec3& value, const glm::dquat& rotation, int axis) {
    const glm::dvec3 v = glm::abs(value);
    const glm::dvec3 r = glm::abs(glm::dvec3(rotation.x, rotation.y, rotation.z));
    const int j = (axis + 1) % 3;
    const int k = (axis + 2) % 3;
    // Bound the cross products used by quaternion-vector multiplication
    // before their terms cancel, for this component only.
    const auto crossMagnitude = [&](int a, int b) { return r[a] * v[b] + r[b] * v[a]; };
    const f64 terms = v[axis] + 2.0 * (std::abs(rotation.w) * crossMagnitude(j, k)
        + r[j] * crossMagnitude(axis, j) + r[k] * crossMagnitude(k, axis));
    return 16.0 * std::numeric_limits<f64>::epsilon() * terms;
}

/**
 * @p ray against a box in an entity's own frame — a slab test, after folding the
 * entity's rotation and translation out of the ray.
 *
 * @details Scale folds into the BOX, not out of the ray: zero would divide by
 *          zero and negative flips rather than shrinks, hence min/max after it.
 */
inline bool rayHitsOBB(const PickRay& ray,
                       const glm::dvec3& centre, const glm::quat& rotation,
                       const glm::vec3& scale,
                       const glm::vec3& localMin, const glm::vec3& localMax,
                       f64& outT) {
    if (!(ray.maxDistance >= 0.0f) || ray.dir == glm::vec3(0.0f) || !std::isfinite(rotation.w)) return false;
    const glm::dvec3 worldDir(ray.dir);
    glm::dvec3 origin = ray.origin - centre;
    glm::dvec3 dir = worldDir;
    glm::dquat inverse(1.0, 0.0, 0.0, 0.0);
    f64 parallelTolerance = 0.0;
    if (rotation.x != 0.0f || rotation.y != 0.0f || rotation.z != 0.0f) {
        inverse = glm::conjugate(glm::normalize(glm::dquat(rotation)));
        origin = inverse * origin;
        dir = inverse * worldDir;
        // Only the basis change introduces rounding into a direction component.
        const f64 magnitude = std::max({std::abs(worldDir.x), std::abs(worldDir.y), std::abs(worldDir.z)});
        parallelTolerance = 16.0 * std::numeric_limits<f64>::epsilon() * magnitude;
    }

    const glm::dvec3 a = glm::dvec3(localMin) * glm::dvec3(scale);
    const glm::dvec3 b = glm::dvec3(localMax) * glm::dvec3(scale);

    f64 enter = 0.0;
    f64 exit = static_cast<f64>(ray.maxDistance);
    for (int axis = 0; axis < 3; ++axis) {
        if (!std::isfinite(dir[axis]) || !std::isfinite(origin[axis])
            || !std::isfinite(a[axis]) || !std::isfinite(b[axis])) return false;
        const f64 lo = std::min(a[axis], b[axis]);
        const f64 hi = std::max(a[axis], b[axis]);
        const f64 speed = std::abs(dir[axis]);
        if (speed == 0.0 || (speed <= parallelTolerance && speed <= rotationComponentRoundoff(worldDir, inverse, axis))) {
            // Parallel to this pair of slabs: it can only ever be inside them.
            if (origin[axis] < lo || origin[axis] > hi) return false;
            continue;
        }
        f64 t0 = (lo - origin[axis]) / dir[axis];
        f64 t1 = (hi - origin[axis]) / dir[axis];
        if (t0 > t1) std::swap(t0, t1);
        enter = std::max(enter, t0);
        exit = std::min(exit, t1);
        if (enter > exit) return false;
    }
    if (enter > static_cast<f64>(std::numeric_limits<f32>::max())) return false;
    outT = enter;
    return true;
}

// Screen overlays draw with the unrebased matrix. World draws also carry the
// translation remainder that the float matrix could not store.
inline glm::dvec3 pickPosition(const Transform& transform, bool screen) {
    const glm::dvec3 position(transform.worldPosition);
    return screen ? position : position + glm::dvec3(transform.worldPositionLow_);
}

inline bool pointInFlatBox(Transform& transform, bool parented, const glm::dvec3& position, f64 px, f64 py,
                           f32 width, f32 height, f32 pivotX, f32 pivotY) {
    if (!hasFlatGeometryArea(transform, parented)) return false;
    if (!parented) {
        return pointInOBB(px, py, position.x, position.y,
                          width * transform.worldScale.x, height * transform.worldScale.y,
                          pivotX, pivotY, transform.worldRotation.z, transform.worldRotation.w);
    }
    if (width == 0.0f || height == 0.0f) return false;
    const auto& matrix = transform.cachedMatrix_;
    const f64 determinant = static_cast<f64>(matrix[0].x) * matrix[1].y
                          - static_cast<f64>(matrix[1].x) * matrix[0].y;
    if (determinant == 0.0 || !std::isfinite(determinant)) return false;
    const f64 dx = px - position.x;
    const f64 dy = py - position.y;
    const f64 localX = (dx * matrix[1].y - dy * matrix[1].x) / determinant;
    const f64 localY = (dy * matrix[0].x - dx * matrix[0].y) / determinant;
    return pointInLocalBox(localX, localY, width, height, pivotX, pivotY);
}

inline bool pointInTransformedBox(Registry& registry, Entity entity, Transform& transform,
                                  f64 px, f64 py, f32 width, f32 height,
                                  f32 pivotX, f32 pivotY, bool screen = false) {
    transform.ensureDecomposed();
    return !registry.has<FlatGeometryCollapsed>(entity)
        && pointInFlatBox(transform, registry.has<Parent>(entity), pickPosition(transform, screen), px, py, width, height, pivotX, pivotY);
}

inline bool rayHitsTransformedBox(const PickRay& ray, Registry& registry, Entity entity, Transform& transform,
                                  f32 width, f32 height, f32 pivotX, f32 pivotY,
                                  f64& outX, f64& outY, f64& outT, bool screen = false) {
    transform.ensureDecomposed();
    const bool parented = registry.has<Parent>(entity);
    const auto& matrix = transform.cachedMatrix_;
    const glm::dvec3 position = pickPosition(transform, screen);
    if (!parented || (matrix[0].z == 0.0f && matrix[1].z == 0.0f)) {
        return rayHitsPlaneZ(ray, position.z, outX, outY, outT)
            && !registry.has<FlatGeometryCollapsed>(entity)
            && pointInFlatBox(transform, parented, position, outX, outY, width, height, pivotX, pivotY);
    }

    // Parented quads draw with the composed basis, including tilt and shear.
    if (width == 0.0f || height == 0.0f || registry.has<FlatGeometryCollapsed>(entity)) return false;
    const glm::dvec3 x(matrix[0]), y(matrix[1]), dir(ray.dir), origin(ray.origin);
    const glm::dvec3 normal = glm::cross(x, y);
    const f64 denom = glm::dot(dir, normal);
    if (denom == 0.0 || !std::isfinite(denom)) return false;
    const glm::dvec3 relative = origin - position;
    const f64 t = -glm::dot(relative, normal) / denom;
    if (!std::isfinite(t) || t < 0.0 || t > ray.maxDistance) return false;

    const glm::dvec3 hit = relative + t * dir;
    const f64 areaSquared = glm::dot(normal, normal);
    const f64 localX = glm::dot(glm::cross(hit, y), normal) / areaSquared;
    const f64 localY = glm::dot(glm::cross(x, hit), normal) / areaSquared;
    if (!pointInLocalBox(localX, localY, width, height, pivotX, pivotY)) return false;
    const glm::dvec3 point = origin + t * dir;
    outX = point.x;
    outY = point.y;
    outT = t;
    return true;
}

// The live hierarchy includes non-layout ancestors. Report -1 if a mask
// clips the point, otherwise return the depth used to order editor picks.
inline i32 pickAncestorDepth(
    Registry& registry,
    Entity entity,
    f64 worldMouseX,
    f64 worldMouseY,
    bool testMasks,
    bool screen = false
) {
    i32 depth = 0;
    while (const auto* parent = registry.tryGet<Parent>(entity)) {
        Entity ancestor = parent->entity;
        if (!registry.valid(ancestor)) break;

        const auto* mask = testMasks ? registry.tryGet<UIMask>(ancestor) : nullptr;
        if (mask && mask->enabled) {
            auto* t = registry.tryGet<Transform>(ancestor);
            auto* node = registry.tryGet<UINode>(ancestor);
            if (t && node) {
                // UINode mask box is pivot-centered.
                if (!pointInTransformedBox(
                    registry, ancestor, *t, worldMouseX, worldMouseY,
                    node->computed_size_.x, node->computed_size_.y, 0.5f, 0.5f, screen
                )) {
                    return -1;
                }
            }
        }
        ++depth;
        entity = ancestor;
    }
    return depth;
}

}  // namespace esengine::ecs
