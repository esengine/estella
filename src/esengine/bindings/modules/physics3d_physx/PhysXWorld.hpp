// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PhysXWorld.hpp
 * @brief   The one 3D world the PhysX backend of Physics3DBindings.hpp steps.
 *
 * Bodies are named by small integers the module hands out, like Jolt's BodyIDs;
 * a PhysX actor pointer never crosses to the SDK.
 */
#pragma once

#include <PxPhysicsAPI.h>

#include <cstdint>
#include <memory>
#include <unordered_map>
#include <vector>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

namespace esengine::physics3d_physx {

/// Sixteen, as in the Jolt backend and the 2D world.
constexpr uint32_t LAYER_COUNT = 16;

/// word0 holds the layer index rather than its bit, so the filter shader reads the
/// live matrix, as Jolt does per pair.
enum FilterWord : uint32_t { kLayerWord = 0, kKindWord = 1 };
/// kKindWord bits.
constexpr uint32_t KIND_CHARACTER = 1u;

struct Body {
    uint32_t id = 0;
    uint32_t entity = 0;
    uint32_t layer = 0;
    physx::PxRigidActor* actor = nullptr;
    bool sensor = false;
    bool character = false;
    /// PhysX has only gravity on or off: a scale other than 1 turns it off and applies
    /// `g * scale` before every substep.
    float gravityScale = 1.0f;
    /// A kinematic body moves by its velocity, as in Jolt; PhysX needs a target each substep.
    physx::PxVec3 kinematicVelocity{0.0f};
    bool hasKinematicVelocity = false;
};

struct Character {
    physx::PxController* controller = nullptr;
    uint32_t entity = 0;
    uint32_t layer = 0;
    /// The vertical speed between moves; a controller does not fall on its own.
    float verticalSpeed = 0.0f;
    bool grounded = false;
    physx::PxVec3 groundNormal{0.0f, 1.0f, 0.0f};
    /// Its own up and gravity (a planet's), set by physics3d_setCharacterFrame; until then +Y and the scene's.
    physx::PxVec3 up{0.0f, 1.0f, 0.0f};
    physx::PxVec3 gravity{0.0f, 0.0f, 0.0f};
    bool ownGravity = false;
    float pushForce = 0.0f;
    float mass = 70.0f;
    /** Actors touched after the last move, so a meeting is reported once. */
    std::vector<const physx::PxRigidActor*> touching;
    std::unique_ptr<Body> body;  // So hits on the kinematic actor name the entity.
};

/// The PxJoint's kind, since the module has no RTTI.
enum class JointKind : uint8_t { Point, Hinge, Slider, Distance, Fixed, SwingTwist, SixDOF };

struct Joint {
    physx::PxJoint* joint = nullptr;
    JointKind kind = JointKind::Fixed;
    /// A slider's motor force, kept so turning the motor back on restores it.
    float maxForce = 0.0f;
};

struct World {
    physx::PxScene* scene = nullptr;
    physx::PxDefaultCpuDispatcher* dispatcher = nullptr;
    physx::PxControllerManager* controllers = nullptr;

    uint32_t masks[LAYER_COUNT];
    std::unordered_map<uint32_t, std::unique_ptr<Body>> bodies;
    uint32_t nextBodyId = 1;

    std::unordered_map<uint32_t, std::unique_ptr<Character>> characters;
    uint32_t nextCharacterId = 1;

    std::unordered_map<uint32_t, Joint> joints;
    /// Keyed by (friction, restitution), so identical bodies share one material.
    std::unordered_map<uint64_t, physx::PxMaterial*> materials;

    std::vector<float> transformBuffer;
    std::vector<float> queryBuffer;
    std::vector<float> contactEnterBuffer;
    std::vector<float> contactEnterSpeedBuffer;
    std::vector<float> contactEnterMassBuffer;
    /** Ten floats per meeting; read after the step, emptied by the next step's first move. */
    std::vector<float> characterHitBuffer;
    bool characterHitsStale = false;
    std::vector<float> contactExitBuffer;
    std::vector<float> sensorEnterBuffer;
    std::vector<float> sensorExitBuffer;

    World() { for (uint32_t& m : masks) m = 0xFFFFFFFFu; }
    bool isValid() const { return scene != nullptr; }

    bool collide(uint32_t a, uint32_t b) const {
        if (a >= LAYER_COUNT || b >= LAYER_COUNT) return false;
        return (masks[a] & (1u << b)) != 0 && (masks[b] & (1u << a)) != 0;
    }
    Body* body(uint32_t id) {
        auto found = bodies.find(id);
        return found == bodies.end() ? nullptr : found->second.get();
    }
};

World& world();
physx::PxPhysics& physics();
/// Friction 0.6, no bounce: the default physics material.
physx::PxMaterial* defaultMaterial();

/// 0 when no entity claims the actor.
inline uint32_t entityOf(const physx::PxActor* actor) {
    if (actor == nullptr || actor->userData == nullptr) return 0;
    return static_cast<const Body*>(actor->userData)->entity;
}

}  // namespace esengine::physics3d_physx
