// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Physics3DContext.hpp
 * @brief   The one 3D world a frame steps, and the layer scheme Jolt asks for.
 */
#pragma once

#include <Jolt/Jolt.h>
#include <Jolt/Core/Factory.h>
#include <Jolt/Core/JobSystemSingleThreaded.h>
#include <Jolt/Core/TempAllocator.h>
#include <Jolt/Physics/PhysicsSystem.h>
#include <Jolt/Physics/Constraints/TwoBodyConstraint.h>
#include <Jolt/Physics/Character/CharacterVirtual.h>

#include <cstdint>
#include <memory>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

namespace esengine::physics3d {

namespace Layers {
/// Sixteen, like the 2D world's mask bits, so a project describes its layers once for both.
static constexpr JPH::uint COUNT = 16;
/// An ObjectLayer packs the layer index with whether the body moves: Jolt asks
/// which broad-phase tree a layer belongs to, and a bare index cannot say.
static constexpr JPH::ObjectLayer of(JPH::uint layer, bool moving) {
    return static_cast<JPH::ObjectLayer>((layer << 1) | (moving ? 1u : 0u));
}
static constexpr JPH::uint indexOf(JPH::ObjectLayer layer) { return layer >> 1; }
static constexpr bool isMoving(JPH::ObjectLayer layer) { return (layer & 1u) != 0; }
static constexpr JPH::ObjectLayer OBJECT_LAYER_COUNT = COUNT * 2;
}  // namespace Layers

namespace BroadPhase {
static constexpr JPH::BroadPhaseLayer STATIC(0);
static constexpr JPH::BroadPhaseLayer MOVING(1);
static constexpr JPH::uint COUNT(2);
}  // namespace BroadPhase

/// Bit i of `masks[l]` means layer l wants to hear from layer i. Both sides must agree,
/// as with the 2D world's category/mask pair.
struct LayerMatrix {
    JPH::uint32 masks[Layers::COUNT];
    LayerMatrix() { for (JPH::uint32& m : masks) m = 0xFFFFFFFFu; }
    bool collide(JPH::uint a, JPH::uint b) const {
        if (a >= Layers::COUNT || b >= Layers::COUNT) return false;
        return (masks[a] & (1u << b)) != 0 && (masks[b] & (1u << a)) != 0;
    }
};

LayerMatrix& layerMatrix();

/// Two static bodies never test against each other, whatever their layers say.
class ObjectLayerPairFilterImpl final : public JPH::ObjectLayerPairFilter {
public:
    bool ShouldCollide(JPH::ObjectLayer a, JPH::ObjectLayer b) const override {
        if (!Layers::isMoving(a) && !Layers::isMoving(b)) return false;
        return layerMatrix().collide(Layers::indexOf(a), Layers::indexOf(b));
    }
};

class BroadPhaseLayerInterfaceImpl final : public JPH::BroadPhaseLayerInterface {
public:
    JPH::uint GetNumBroadPhaseLayers() const override { return BroadPhase::COUNT; }
    JPH::BroadPhaseLayer GetBroadPhaseLayer(JPH::ObjectLayer layer) const override {
        return Layers::isMoving(layer) ? BroadPhase::MOVING : BroadPhase::STATIC;
    }
#if defined(JPH_EXTERNAL_PROFILE) || defined(JPH_PROFILE_ENABLED)
    const char* GetBroadPhaseLayerName(JPH::BroadPhaseLayer layer) const override {
        return layer == BroadPhase::STATIC ? "static" : "moving";
    }
#endif
};

class ObjectVsBroadPhaseLayerFilterImpl final : public JPH::ObjectVsBroadPhaseLayerFilter {
public:
    bool ShouldCollide(JPH::ObjectLayer a, JPH::BroadPhaseLayer b) const override {
        // A static body only ever needs the moving tree; a moving one needs both.
        return Layers::isMoving(a) || b == BroadPhase::MOVING;
    }
};

/// Built by physics3d_init, torn down by shutdown.
struct Context {
    JPH::PhysicsSystem* system = nullptr;
    JPH::TempAllocatorImpl* temp = nullptr;
    /// A thread pool on a device; the calling thread alone on the web (a wasm side module has no threads).
    JPH::JobSystem* jobs = nullptr;
    JPH::Factory* factory = nullptr;

    BroadPhaseLayerInterfaceImpl broadPhaseLayers;
    ObjectVsBroadPhaseLayerFilterImpl objectVsBroadPhase;
    ObjectLayerPairFilterImpl objectPairs;

    std::unordered_map<uint32_t, uint32_t> entityOf;
    /// Refilled every step: (entity, px,py,pz, qx,qy,qz,qw) per active body.
    std::vector<float> transformBuffer;
    std::vector<float> queryBuffer;
    /** The last solver sub-step (step / collision steps); a constraint impulse over it is the force it held with. */
    float solverStep = 1.0f / 60.0f;

    /// Enter carries (entityA, entityB, nx,ny,nz, px,py,pz); exit only the pair, because Jolt
    /// has both bodies locked then and one may already be gone.
    std::vector<float> contactEnterBuffer;
    std::vector<float> contactEnterSpeedBuffer;
    std::vector<float> contactEnterMassBuffer;
    /** Ten floats per meeting; read after the step, emptied by the next step's first move. */
    std::vector<float> characterHitBuffer;
    bool characterHitsStale = false;
    std::vector<float> contactExitBuffer;
    std::vector<float> sensorEnterBuffer;
    std::vector<float> sensorExitBuffer;

    /// Remembered at registration: OnContactRemoved cannot ask a body whether it is a sensor.
    std::unordered_set<uint32_t> sensorBodies;

    /// One joint per authoring entity, as in the 2D world.
    std::unordered_map<uint32_t, JPH::Ref<JPH::TwoBodyConstraint>> constraints;
    /// Bodies a joint asked not to collide, as assemblies: Jolt filters per body, not per
    /// constraint, and joining two assemblies merges their members.
    std::unordered_map<uint32_t, uint32_t> jointGroupOf;
    std::unordered_map<uint32_t, std::vector<uint32_t>> jointGroupMembers;
    /// A body leaves its assembly when the last joint holding it goes.
    std::unordered_map<uint32_t, uint32_t> jointHolds;
    uint32_t nextJointGroup = 1;

    /// A CharacterVirtual is swept, not solved: it climbs stairs and holds slopes without
    /// inheriting momentum from what it stands on.
    std::unordered_map<uint32_t, std::unique_ptr<JPH::CharacterVirtual>> characters;
    std::unordered_map<uint32_t, uint32_t> characterLayers;
    /** Bodies each character touched after its last move, so a meeting is reported once. */
    std::unordered_map<uint32_t, std::vector<uint32_t>> characterTouching;
    /// A character's own up and gravity (a planet's, where it stands), set by physics3d_setCharacterFrame. Absent: +Y and the world's.
    struct CharacterFrame { JPH::Vec3 up; JPH::Vec3 gravity; };
    std::unordered_map<uint32_t, CharacterFrame> characterFrames;
    uint32_t nextCharacterId = 1;
    /// The world does not contain characters, so without this they walk through each other.
    JPH::CharacterVsCharacterCollisionSimple characterVsCharacter;

    bool isValid() const { return system != nullptr; }
};

Context& ctx();

}  // namespace esengine::physics3d
