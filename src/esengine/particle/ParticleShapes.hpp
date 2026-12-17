// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ParticleShapes.hpp
 * @brief   Where a particle is born and which way it leaves, from the emitter's config.
 *
 * Kept apart from the simulation so the shapes are tested as distributions: a
 * rendered picture cannot show whether directions are isotropic. Local +Y is the
 * axis a directed shape points along, as a 2D cone does.
 */
#pragma once

#include "../core/Types.hpp"
#include "../math/Math.hpp"
#include "../ecs/components/ParticleEmitter.hpp"

#include <algorithm>
#include <cmath>
#include <functional>

namespace esengine::particle {

/** A uniform draw in [a, b). Injected so a test can be deterministic. */
using RandomRange = std::function<f32(f32, f32)>;

/** All a spawn needs from a Transform. */
struct EmitterFrame {
    glm::vec3 position{0.0f};
    glm::quat rotation{1.0f, 0.0f, 0.0f, 0.0f};
    glm::vec3 scale{1.0f};
};

/** A local point placed in the world: scale sizes the shape, rotation aims it. */
inline glm::vec3 worldPointOf(const glm::vec3& local, const EmitterFrame& f) {
    return f.position + f.rotation * (local * f.scale);
}

/** Rotation alone: scaling an aim would skew a cone's half-angle, and translating
 *  one would make it depend on where the emitter stands. */
inline glm::vec3 worldDirOf(const glm::vec3& local, const EmitterFrame& f) {
    return f.rotation * local;
}

/** One birth, in EMITTER LOCAL space. */
struct SpawnSample {
    glm::vec3 position{0.0f};
    glm::vec3 direction{0.0f, 1.0f, 0.0f};
};

/**
 * @brief A direction inside the cap of half-angle @p halfAngle about local +Y.
 *        cos(theta) is drawn uniform, not theta, which would crowd the axis.
 *        PI/2 is the +Y hemisphere and PI the whole sphere.
 */
inline glm::vec3 coneDirection(f32 halfAngle, const RandomRange& rand, f32 arc = math::TWO_PI) {
    const f32 cosTheta = rand(std::cos(halfAngle), 1.0f);
    const f32 sinTheta = std::sqrt(std::max(0.0f, 1.0f - cosTheta * cosTheta));
    const f32 phi = rand(0.0f, arc);
    return glm::vec3(sinTheta * std::cos(phi), cosTheta, sinTheta * std::sin(phi));
}

/** The part of a full turn @p emitter's shape is born over, in radians: shapeArc, held to one turn. */
inline f32 shapeArcRadians(const ecs::ParticleEmitter& emitter) {
    const f32 arc = std::isfinite(emitter.shapeArc) ? emitter.shapeArc : 360.0f;
    return std::clamp(arc, 0.0f, 360.0f) * math::DEG_TO_RAD;
}

/** Where in from the rim births begin, as a fraction of the radius: 0 at a full shapeThickness, 1 at a rim-only one. */
inline f32 shapeInner(const ecs::ParticleEmitter& emitter) {
    const f32 thickness = std::isfinite(emitter.shapeThickness) ? emitter.shapeThickness : 1.0f;
    return 1.0f - std::clamp(thickness, 0.0f, 1.0f);
}

/**
 * @brief One sample from @p emitter's shape, in emitter local space. shapeArc and shapeThickness narrow the
 *        draws without adding any, so at 360 and 1 a seeded effect draws as if they were absent.
 */
inline SpawnSample sampleShape(const ecs::ParticleEmitter& emitter, const RandomRange& rand) {
    SpawnSample s;
    const f32 arc = shapeArcRadians(emitter);
    const f32 inner = shapeInner(emitter);
    // Point and Box have no aim of their own: they take an angle in the emitter's
    // local XY plane, as a 2D emitter does.
    auto planarAim = [&] {
        const f32 a = rand(emitter.angleSpreadMin, emitter.angleSpreadMax) * math::DEG_TO_RAD;
        return glm::vec3(std::cos(a), std::sin(a), 0.0f);
    };

    switch (static_cast<ecs::EmitterShape>(emitter.shape)) {
        case ecs::EmitterShape::Circle: {
            // In the emitter's local plane, so a rotated emitter carries its circle.
            const f32 angle = rand(0.0f, arc);
            const f32 radius = rand(inner * emitter.shapeRadius, emitter.shapeRadius);
            s.position = glm::vec3(std::cos(angle) * radius, std::sin(angle) * radius, 0.0f);
            s.direction = radius > 0.001f ? s.position / radius : planarAim();
            break;
        }
        case ecs::EmitterShape::Box: {
            // A filled volume; a depthless one is a 2D rectangle.
            s.position = glm::vec3(
                rand(-emitter.shapeSize.x * 0.5f, emitter.shapeSize.x * 0.5f),
                rand(-emitter.shapeSize.y * 0.5f, emitter.shapeSize.y * 0.5f),
                emitter.shapeSize.z > 0.0f
                    ? rand(-emitter.shapeSize.z * 0.5f, emitter.shapeSize.z * 0.5f) : 0.0f);
            s.direction = planarAim();
            break;
        }
        case ecs::EmitterShape::Cone: {
            const f32 halfAngle = emitter.shapeAngle * 0.5f * math::DEG_TO_RAD;
            s.direction = coneDirection(halfAngle, rand, arc);
            // Sampled independently of the velocity, so a birthplace does not
            // predict where the particle goes.
            s.position = coneDirection(halfAngle, rand, arc) * rand(inner * emitter.shapeRadius, emitter.shapeRadius);
            break;
        }
        case ecs::EmitterShape::Sphere:
        case ecs::EmitterShape::Hemisphere: {
            const bool full = static_cast<ecs::EmitterShape>(emitter.shape)
                              == ecs::EmitterShape::Sphere;
            const f32 half = full ? math::PI : math::HALF_PI;
            s.direction = coneDirection(half, rand, arc);
            // Uniform through the volume (a radius linear in the draw piles particles
            // at the centre). A shell draws from the inner radius's share of the volume up.
            s.position = coneDirection(half, rand, arc)
                       * (emitter.shapeRadius * std::cbrt(rand(inner * inner * inner, 1.0f)));
            break;
        }
        case ecs::EmitterShape::Point:
        default:
            s.direction = planarAim();
            break;
    }
    return s;
}

}  // namespace esengine::particle
