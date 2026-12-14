// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RigidBody3D.hpp
 * @brief   3D bodies and shapes, separate from 2D; an entity with both uses 2D.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"
#include "../../math/Math.hpp"
#include "./BodyType.hpp"

namespace esengine::ecs {

/** @brief A body in the 3D world. */
ES_COMPONENT()
struct RigidBody3D {
    /** @brief Static never moves, Kinematic is moved by hand, Dynamic is solved. */
    ES_PROPERTY(enum=BodyType)
    BodyType bodyType{BodyType::Dynamic};

    /** @brief Scales this body's share of the world's gravity. 0 = weightless. */
    ES_PROPERTY(min=0)
    f32 gravityScale{1.0f};

    ES_PROPERTY(min=0)
    f32 linearDamping{0.05f};

    ES_PROPERTY(min=0)
    f32 angularDamping{0.05f};

    /** @brief Its mass in kilograms. 0 = as heavy as its shape at the density of water,
     *         a ball of 10 cm radius 4.2 kg; set it to make a hollow thing light or a small thing
     *         heavy. A static or kinematic body has none: nothing moves it. */
    ES_PROPERTY(min=0, tooltip="Kilograms. 0 = from its shape at the density of water (a ball of 10 cm radius is 4.2 kg).")
    f32 mass{0.0f};

    /** @brief Keeps the body upright: the solver may move it, never turn it. What a
     *         character on legs wants, and what a crate does not. */
    ES_PROPERTY()
    bool fixedRotation{false};

    /** @brief Which collision layer this body is in (0..15). ONE layer, unlike the
     *         2D world's category bits: Jolt classifies a body by a single id. */
    ES_PROPERTY(min=0, max=15, advanced)
    u32 layer{0};

    /** @brief Continuous collision along the whole step, for fast bodies. */
    ES_PROPERTY(advanced)
    bool continuousCollision{false};

    /** @brief Disabled bodies are left out of the world entirely. */
    ES_PROPERTY()
    bool enabled{true};
};

/** @brief An axis-aligned box, sized in world units around the entity's origin. */
ES_COMPONENT()
struct BoxCollider3D {
    // World units at the reference 100 a metre, scaled by the project's units per metre (sdk ecs/worldUnits.ts).
    ES_PROPERTY()
    glm::vec3 halfExtents{50.0f, 50.0f, 50.0f};

    /** @brief Where the shape sits from the entity's origin, in world units; zero is centred on it. */
    ES_PROPERTY(optional)
    glm::vec3 center{0.0f, 0.0f, 0.0f};

    ES_PROPERTY(min=0)
    f32 friction{0.3f};

    ES_PROPERTY(min=0, max=1)
    f32 restitution{0.0f};

    /** @brief A sensor reports overlaps and stops nothing. */
    ES_PROPERTY()
    bool isSensor{false};

    ES_PROPERTY()
    bool enabled{true};
};

ES_COMPONENT()
struct SphereCollider3D {
    ES_PROPERTY(min=0)
    f32 radius{50.0f};

    /** @brief Where the shape sits from the entity's origin, in world units; zero is centred on it. */
    ES_PROPERTY(optional)
    glm::vec3 center{0.0f, 0.0f, 0.0f};

    ES_PROPERTY(min=0)
    f32 friction{0.3f};

    ES_PROPERTY(min=0, max=1)
    f32 restitution{0.0f};

    ES_PROPERTY()
    bool isSensor{false};

    ES_PROPERTY()
    bool enabled{true};
};

/** @brief Upright capsule, total height 2*(halfHeight + radius). */
ES_COMPONENT()
struct CapsuleCollider3D {
    ES_PROPERTY(min=0)
    f32 radius{30.0f};

    ES_PROPERTY(min=0)
    f32 halfHeight{50.0f};

    /** @brief Where the shape sits from the entity's origin, in world units; zero is centred on it. */
    ES_PROPERTY(optional)
    glm::vec3 center{0.0f, 0.0f, 0.0f};

    ES_PROPERTY(min=0)
    f32 friction{0.3f};

    ES_PROPERTY(min=0, max=1)
    f32 restitution{0.0f};

    ES_PROPERTY()
    bool isSensor{false};

    ES_PROPERTY()
    bool enabled{true};
};

/** @brief Mesh collider for level geometry: always static, triangles one-sided. */
ES_COMPONENT()
struct MeshCollider3D {
    /** @brief The geometry to collide against. Its triangles are used directly. */
    ES_PROPERTY(asset = mesh, tooltip="Geometry (.esmesh) to collide against.")
    resource::MeshHandle mesh;

    ES_PROPERTY(min=0)
    f32 friction{0.3f};

    ES_PROPERTY(min=0, max=1)
    f32 restitution{0.0f};

    /** @brief Which collision layer the geometry is in (0..15). */
    ES_PROPERTY(min=0, max=15, advanced)
    u32 layer{0};

    ES_PROPERTY()
    bool enabled{true};
};

/** @brief Convex hull of a mesh, usable by dynamic bodies. */
ES_COMPONENT()
struct ConvexCollider3D {
    /** @brief Geometry whose hull is the shape. Its concave detail is filled in. */
    ES_PROPERTY(asset = mesh, tooltip="Geometry (.esmesh) whose convex hull collides.")
    resource::MeshHandle mesh;

    ES_PROPERTY(min=0)
    f32 friction{0.3f};

    ES_PROPERTY(min=0, max=1)
    f32 restitution{0.0f};

    ES_PROPERTY()
    bool isSensor{false};

    ES_PROPERTY()
    bool enabled{true};
};

/**
 * @brief Kinematic character mover, swept; set @ref velocity each step (vertical is carried). Replaces
 * RigidBody3D.
 */
ES_COMPONENT()
struct CharacterController3D {
    /** @brief Desired velocity in world units/second. A positive y is a jump. */
    ES_PROPERTY()
    glm::vec3 velocity{0.0f, 0.0f, 0.0f};

    /** @brief World units, as every length here: these defaults are a 1.6 m person at the reference scale of 100 units
     *         a metre, and scale with the project's units per metre (sdk ecs/worldUnits.ts). They read 0.3 / 0.5 before —
     *         metres, under a solver that reads centimetres by default, which made a 3 mm character. */
    ES_PROPERTY(min=0)
    f32 radius{30.0f};

    /** @brief Half the cylinder; total height is `2*(halfHeight + radius)`. */
    ES_PROPERTY(min=0)
    f32 halfHeight{50.0f};

    /** @brief Steepest ground it can stand on. Beyond this it slides. */
    ES_PROPERTY(min=0, max=1.5708, unit="rad")
    f32 maxSlope{0.87f};

    /** @brief Tallest step it climbs instead of stopping at. 0 = climbs nothing. */
    ES_PROPERTY(min=0, advanced)
    f32 stepHeight{40.0f};

    /** @brief How far it reaches down to stay on the floor over a crest. 0 = off. */
    ES_PROPERTY(min=0, advanced)
    f32 snapDown{50.0f};

    /** @brief Mass used when it pushes dynamic bodies. */
    ES_PROPERTY(min=0, advanced)
    f32 mass{70.0f};

    /** @brief Newtons it can push with; 0 pushes nothing. */
    ES_PROPERTY(min=0, advanced)
    f32 pushForce{5000.0f};

    ES_PROPERTY()
    bool enabled{true};

    /** @brief Which collision layer it is in (0..15). */
    ES_PROPERTY(min=0, max=15, advanced)
    u32 layer{0};

    /** @brief Output: standing on ground it can walk on. */
    ES_PROPERTY(advanced)
    bool isOnFloor{false};

    /** @brief Output: the floor's normal; zero while airborne. */
    ES_PROPERTY(advanced)
    glm::vec3 floorNormal{0.0f, 0.0f, 0.0f};

    /** @brief Output: what it actually moved, per second, after collisions. */
    ES_PROPERTY(advanced)
    glm::vec3 realVelocity{0.0f, 0.0f, 0.0f};
};

}  // namespace esengine::ecs
