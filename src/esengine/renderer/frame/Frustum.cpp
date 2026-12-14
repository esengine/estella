// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Frustum.cpp
 * @brief   Frustum extraction and the plane tests behind culling.
 */
#include "./Frustum.hpp"

#include <glm/gtc/type_ptr.hpp>

#include <bit>
#include <cmath>
#include <limits>

namespace esengine {

f32 Plane::signedDistance(const glm::vec3& point) const {
    return glm::dot(normal, point) + distance;
}

void Frustum::extractFromMatrix(const glm::mat4& vp) {
    const f32* m = glm::value_ptr(vp);

    planes[0].normal = glm::vec3(m[3] + m[0], m[7] + m[4], m[11] + m[8]);
    planes[0].distance = m[15] + m[12];

    planes[1].normal = glm::vec3(m[3] - m[0], m[7] - m[4], m[11] - m[8]);
    planes[1].distance = m[15] - m[12];

    planes[2].normal = glm::vec3(m[3] + m[1], m[7] + m[5], m[11] + m[9]);
    planes[2].distance = m[15] + m[13];

    planes[3].normal = glm::vec3(m[3] - m[1], m[7] - m[5], m[11] - m[9]);
    planes[3].distance = m[15] - m[13];

    planes[4].normal = glm::vec3(m[3] + m[2], m[7] + m[6], m[11] + m[10]);
    planes[4].distance = m[15] + m[14];

    planes[5].normal = glm::vec3(m[3] - m[2], m[7] - m[6], m[11] - m[10]);
    planes[5].distance = m[15] - m[14];

    for (u32 i = 0; i < 6; ++i) {
        f32 len = glm::length(planes[i].normal);
        if (len > 1e-7f) {
            planes[i].normal /= len;
            planes[i].distance /= len;
        }
    }
}

namespace {
/** How far a perspective sun's cascades reach when no shadow distance is set, in metres: a common default reach for a movable light's cascades. */

bool outsidePlane(const Plane& plane, const glm::vec3& center, const glm::vec3& halfExtents) {
    const f32 r = halfExtents.x * std::abs(plane.normal.x) +
                  halfExtents.y * std::abs(plane.normal.y) +
                  halfExtents.z * std::abs(plane.normal.z);
    return plane.signedDistance(center) < -r;
}

glm::vec3 supportMinimum(const Plane& plane, const glm::vec3& minimum, const glm::vec3& maximum) {
    return {plane.normal.x < 0.0f ? maximum.x : minimum.x,
            plane.normal.y < 0.0f ? maximum.y : minimum.y,
            plane.normal.z < 0.0f ? maximum.z : minimum.z};
}
}  // namespace

bool Frustum::intersectsAABB(const glm::vec3& center, const glm::vec3& halfExtents) const {
    for (const Plane& plane : planes) {
        if (outsidePlane(plane, center, halfExtents)) return false;
    }
    return true;
}

bool Frustum::intersectsAABB(const glm::vec3& center, const glm::vec3& halfExtents, u32 planesToCheck) const {
    planesToCheck &= kAllPlanes;
    if (planesToCheck == kAllPlanes) return intersectsAABB(center, halfExtents);
    for (; planesToCheck; planesToCheck &= planesToCheck - 1) {
        if (outsidePlane(planes[std::countr_zero(planesToCheck)], center, halfExtents)) return false;
    }
    return true;
}

u32 Frustum::remainingAABBPlanes(const glm::vec3& minimum, const glm::vec3& maximum) const {
    const glm::vec3 largest = glm::max(glm::abs(minimum), glm::abs(maximum));
    u32 mask = 0;
    for (u32 i = 0; i < kPlaneCount; ++i) {
        const Plane& plane = planes[i];
        const f32 magnitude = glm::dot(glm::abs(plane.normal), largest) + std::abs(plane.distance);
        // The group and child tests use different forms of the plane equation.
        // Keep near-boundary planes so rounding in either form cannot skip a test.
        const f32 margin = magnitude * (16.0f * std::numeric_limits<f32>::epsilon());
        if (!(plane.signedDistance(supportMinimum(plane, minimum, maximum)) > margin)) mask |= 1u << i;
    }
    return mask;
}

bool Frustum::containsAABB(const glm::vec3& minimum, const glm::vec3& maximum) const {
    for (const Plane& plane : planes) {
        if (!(plane.signedDistance(supportMinimum(plane, minimum, maximum)) >= 0.0f)) return false;
    }
    return true;
}

bool Frustum::intersectsSweptSphere(const glm::vec3& a, const glm::vec3& b, f32 radius) const {
    for (u32 i = 0; i < 6; ++i) {
        if (planes[i].signedDistance(a) < -radius && planes[i].signedDistance(b) < -radius) return false;
    }
    return true;
}

}  // namespace esengine
