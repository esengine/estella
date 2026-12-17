// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Math.hpp
 * @brief   GLM configuration, math constants and TRS / Euler / quaternion helpers.
 */
#pragma once

// =============================================================================
// GLM Configuration
// =============================================================================

// SIMD comes from the build flags (-msse2 -msimd128); GLM vectorizes with unaligned
// loads. GLM_FORCE_DEFAULT_ALIGNED_GENTYPES stays off: alignment would bloat vec3-heavy
// components and change the pointer-layout ABI for a marginal gain.
#ifndef GLM_FORCE_RADIANS
    #define GLM_FORCE_RADIANS
#endif
#ifndef GLM_FORCE_DEPTH_ZERO_TO_ONE
    #define GLM_FORCE_DEPTH_ZERO_TO_ONE
#endif
#ifndef GLM_ENABLE_EXPERIMENTAL
    #define GLM_ENABLE_EXPERIMENTAL
#endif

// =============================================================================
// GLM Includes
// =============================================================================

#include <cmath>

#include <glm/glm.hpp>
#include <glm/gtc/matrix_transform.hpp>
#include <glm/gtc/type_ptr.hpp>
#include <glm/gtc/quaternion.hpp>
#include <glm/gtx/quaternion.hpp>
#include <glm/gtx/euler_angles.hpp>

namespace esengine {

namespace math {

// =============================================================================
// Constants
// =============================================================================

constexpr float PI = 3.14159265358979323846f;

constexpr float TWO_PI = 2.0f * PI;

constexpr float HALF_PI = 0.5f * PI;

constexpr float DEG_TO_RAD = PI / 180.0f;

constexpr float RAD_TO_DEG = 180.0f / PI;

constexpr float EPSILON = 1e-6f;

// =============================================================================
// Angle Conversion
// =============================================================================

inline float toRadians(float degrees) {
    return degrees * DEG_TO_RAD;
}

inline float toDegrees(float radians) {
    return radians * RAD_TO_DEG;
}

inline glm::vec3 toRadians(const glm::vec3& degrees) {
    return degrees * DEG_TO_RAD;
}

inline glm::vec3 toDegrees(const glm::vec3& radians) {
    return radians * RAD_TO_DEG;
}

// =============================================================================
// Interpolation
// =============================================================================

template<typename T>
inline T lerp(const T& a, const T& b, float t) {
    return a + t * (b - a);
}

template<typename T>
inline T clamp(const T& value, const T& min, const T& max) {
    return glm::clamp(value, min, max);
}

// =============================================================================
// Comparisons
// =============================================================================

/** The sRGB transfer function's inverse, per channel. */
inline glm::vec3 srgbToLinear(const glm::vec3& c) {
    const auto channel = [](float v) {
        return v <= 0.04045f ? v / 12.92f : std::pow((v + 0.055f) / 1.055f, 2.4f);
    };
    return {channel(c.r), channel(c.g), channel(c.b)};
}

/** True when |a - b| < epsilon. */
inline bool approxEqual(float a, float b, float epsilon = EPSILON) {
    return std::abs(a - b) < epsilon;
}

inline bool approxEqual(const glm::vec3& a, const glm::vec3& b, float epsilon = EPSILON) {
    return approxEqual(a.x, b.x, epsilon) &&
           approxEqual(a.y, b.y, epsilon) &&
           approxEqual(a.z, b.z, epsilon);
}

// =============================================================================
// Projection Matrices
// =============================================================================

inline glm::mat4 ortho(float left, float right, float bottom, float top, float nearPlane, float farPlane) {
    // _NO, spelled out: the build defines GLM_FORCE_DEPTH_ZERO_TO_ONE, and a
    // projection that silently followed it would contradict the one convention
    // ClipDepthRange states the engine builds for.
    return glm::orthoRH_NO(left, right, bottom, top, nearPlane, farPlane);
}

/** @p fov is in radians. */
inline glm::mat4 perspective(float fov, float aspect, float nearPlane, float farPlane) {
    // See ortho: the engine's convention is stated, not inherited from a macro.
    return glm::perspectiveRH_NO(fov, aspect, nearPlane, farPlane);
}

inline glm::mat4 lookAt(const glm::vec3& eye, const glm::vec3& center, const glm::vec3& up) {
    return glm::lookAt(eye, center, up);
}

// =============================================================================
// Matrix Decomposition
// =============================================================================

/** Splits a TRS matrix; @p rotation is Euler angles in radians. */
inline void decompose(const glm::mat4& matrix, glm::vec3& position, glm::vec3& rotation, glm::vec3& scale) {
    position = glm::vec3(matrix[3]);

    scale.x = glm::length(glm::vec3(matrix[0]));
    scale.y = glm::length(glm::vec3(matrix[1]));
    scale.z = glm::length(glm::vec3(matrix[2]));

    // Guard zero-scale axes: dividing by 0 produces NaN/Inf that propagates
    // silently into Euler angles and corrupts every downstream transform.
    const float sx = scale.x > EPSILON ? scale.x : EPSILON;
    const float sy = scale.y > EPSILON ? scale.y : EPSILON;
    const float sz = scale.z > EPSILON ? scale.z : EPSILON;

    glm::mat3 rotMatrix(
        glm::vec3(matrix[0]) / sx,
        glm::vec3(matrix[1]) / sy,
        glm::vec3(matrix[2]) / sz
    );

    rotation.x = std::atan2(rotMatrix[2][1], rotMatrix[2][2]);
    rotation.y = std::atan2(-rotMatrix[2][0],
        std::sqrt(rotMatrix[2][1] * rotMatrix[2][1] + rotMatrix[2][2] * rotMatrix[2][2]));
    rotation.z = std::atan2(rotMatrix[1][0], rotMatrix[0][0]);
}

/** Splits a TRS matrix; a reflection lands on a negative scale axis. */
inline void decompose(const glm::mat4& matrix, glm::vec3& position, glm::quat& rotation, glm::vec3& scale) {
    position = glm::vec3(matrix[3]);

    scale.x = glm::length(glm::vec3(matrix[0]));
    scale.y = glm::length(glm::vec3(matrix[1]));
    scale.z = glm::length(glm::vec3(matrix[2]));

    // A planar reflection stays a Z rotation plus signed XY scale. This also
    // keeps a collapsed axis from producing a non-unit rotation quaternion.
    if (matrix[0].z == 0.0f && matrix[1].z == 0.0f && matrix[2].x == 0.0f && matrix[2].y == 0.0f) {
        glm::vec2 direction{1.0f, 0.0f};
        if (scale.x > EPSILON) {
            direction = glm::vec2(matrix[0]) / scale.x;
            if (matrix[0].x * matrix[1].y - matrix[0].y * matrix[1].x < 0.0f) scale.y = -scale.y;
        } else if (scale.y > EPSILON) {
            direction = glm::vec2(matrix[1].y, -matrix[1].x) / scale.y;
        }
        scale.z = matrix[2].z;
        rotation = glm::quat_cast(glm::mat3(glm::vec3(direction, 0.0f),
                                            glm::vec3(-direction.y, direction.x, 0.0f),
                                            glm::vec3(0.0f, 0.0f, 1.0f)));
        return;
    }

    // Quaternion conversion requires a proper rotation, not a reflection.
    // Put the spatial reflection on one scale axis before converting the basis.
    if (glm::determinant(glm::mat3(matrix)) < 0.0f) scale.x = -scale.x;

    const float sx = std::abs(scale.x) > EPSILON ? scale.x : std::copysign(EPSILON, scale.x);
    const float sy = scale.y > EPSILON ? scale.y : EPSILON;
    const float sz = scale.z > EPSILON ? scale.z : EPSILON;

    glm::mat3 rotMatrix(
        glm::vec3(matrix[0]) / sx,
        glm::vec3(matrix[1]) / sy,
        glm::vec3(matrix[2]) / sz
    );

    rotation = glm::quat_cast(rotMatrix);
}

// =============================================================================
// Quaternion Utilities
// =============================================================================

/** Euler angles are radians, X/Y/Z (pitch, yaw, roll). */
inline glm::quat eulerToQuat(const glm::vec3& euler) {
    return glm::quat(euler);
}

inline glm::vec3 quatToEuler(const glm::quat& quat) {
    return glm::eulerAngles(quat);
}

inline glm::quat eulerDegreesToQuat(const glm::vec3& degrees) {
    return glm::quat(toRadians(degrees));
}

inline glm::vec3 quatToEulerDegrees(const glm::quat& quat) {
    return toDegrees(glm::eulerAngles(quat));
}

// =============================================================================
// Transform Matrix Construction
// =============================================================================

/** Returns T * R * S. */
inline glm::mat4 compose(const glm::vec3& position, const glm::quat& rotation, const glm::vec3& scale) {
    glm::mat4 result = glm::mat4(1.0f);
    result = glm::translate(result, position);
    result *= glm::mat4_cast(rotation);
    result = glm::scale(result, scale);
    return result;
}

/** Returns T * Rx * Ry * Rz * S, with @p rotation in radians. */
inline glm::mat4 compose(const glm::vec3& position, const glm::vec3& rotation, const glm::vec3& scale) {
    glm::mat4 result = glm::mat4(1.0f);
    result = glm::translate(result, position);
    result = glm::rotate(result, rotation.x, glm::vec3(1.0f, 0.0f, 0.0f));
    result = glm::rotate(result, rotation.y, glm::vec3(0.0f, 1.0f, 0.0f));
    result = glm::rotate(result, rotation.z, glm::vec3(0.0f, 0.0f, 1.0f));
    result = glm::scale(result, scale);
    return result;
}

}  // namespace math
}  // namespace esengine
