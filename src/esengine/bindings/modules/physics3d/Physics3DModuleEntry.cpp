// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Physics3DModuleEntry.cpp
 * @brief   The 3D physics side module's entry points: one world, built and stepped by the SDK.
 */
#include "./Physics3DBindings.hpp"
#include "./Physics3DContext.hpp"

#include <Jolt/Physics/Body/BodyCreationSettings.h>
#include <Jolt/Physics/Collision/CastResult.h>
#include <Jolt/Physics/Collision/RayCast.h>
#include <Jolt/Physics/Collision/Shape/BoxShape.h>
#include <Jolt/Physics/Collision/Shape/CapsuleShape.h>
#include <Jolt/Physics/Collision/Shape/ConvexHullShape.h>
#include <Jolt/Physics/Collision/Shape/MeshShape.h>
#include <Jolt/Physics/Collision/Shape/RotatedTranslatedShape.h>
#include <Jolt/Physics/Collision/Shape/SphereShape.h>
#include <Jolt/Physics/Collision/Shape/StaticCompoundShape.h>
#include <Jolt/Physics/Character/CharacterVirtual.h>
#include <Jolt/Physics/Collision/CollideShape.h>
#include <Jolt/Physics/Collision/CollisionCollectorImpl.h>
#include <Jolt/Physics/Collision/CollisionDispatch.h>
#include <Jolt/Physics/Collision/ContactListener.h>
#include <limits>
#include <Jolt/Physics/Collision/ShapeCast.h>
#include <Jolt/RegisterTypes.h>

#include <cstddef>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>
#include <mutex>
#include <numeric>
#include <thread>
#include <vector>

#ifndef __EMSCRIPTEN__
#include <Jolt/Core/JobSystemThreadPool.h>
#endif

using namespace JPH;
using esengine::physics3d::Context;
namespace Layers = esengine::physics3d::Layers;

namespace esengine::physics3d {
Context& ctx() {
    static Context instance;
    return instance;
}
LayerMatrix& layerMatrix() {
    static LayerMatrix instance;
    return instance;
}
}  // namespace esengine::physics3d

namespace {

Context& g() { return esengine::physics3d::ctx(); }

/// A ceiling on one step's working set; a step gives it all back.
constexpr JPH::uint TEMP_ARENA_BYTES = 8 * 1024 * 1024;

/// Character and body ids share one owner map, so a character's key is tagged.
/// Bodies never reach this bit: Jolt packs a BodyID's index into the low 23.
constexpr uint32_t CHARACTER_ID_TAG = 0x80000000u;

EMotionType motionTypeOf(int value) {
    switch (value) {
        case 1: return EMotionType::Kinematic;
        case 2: return EMotionType::Dynamic;
        default: return EMotionType::Static;
    }
}

ObjectLayer layerOf(EMotionType motion, uint32_t layer) {
    return esengine::physics3d::Layers::of(layer, motion != EMotionType::Static);
}

/// Gravity, damping and rotation lock, shared by every add.
struct BodyMotion {
    int motion = 0;
    float gravityScale = 1.0f;
    float linearDamping = 0.0f;
    float angularDamping = 0.0f;
    int fixedRotation = 0;
    uint32_t layer = 0;
    int continuous = 0;
};

/// 0 when nothing claims the body.
uint32_t entityOfBody(const BodyID& id) {
    auto found = g().entityOf.find(id.GetIndexAndSequenceNumber());
    return found == g().entityOf.end() ? 0u : found->second;
}

/**
 * Jolt calls this with every body locked, so it reads only its own tables and the
 * given geometry. On a device it runs on several threads at once: writes go under a
 * lock in any order, which sortContactEvents fixes after the step.
 */
class ContactRecorder final : public ContactListener {
public:
    void OnContactAdded(const Body& body1, const Body& body2, const ContactManifold& manifold,
                        ContactSettings&) override {
        std::lock_guard<std::mutex> hold(lock_);
        const uint32_t a = body1.GetID().GetIndexAndSequenceNumber();
        const uint32_t b = body2.GetID().GetIndexAndSequenceNumber();
        const uint32_t entityA = entityOfBody(body1.GetID());
        const uint32_t entityB = entityOfBody(body2.GetID());
        if (entityA == 0 && entityB == 0) return;

        const bool aIsSensor = g().sensorBodies.count(a) != 0;
        const bool bIsSensor = g().sensorBodies.count(b) != 0;
        if (aIsSensor || bIsSensor) {
            // The sensor is named first, so a listener knows which side it subscribed to.
            g().sensorEnterBuffer.push_back(static_cast<float>(aIsSensor ? entityA : entityB));
            g().sensorEnterBuffer.push_back(static_cast<float>(aIsSensor ? entityB : entityA));
            return;
        }
        const RVec3 point = manifold.GetWorldSpaceContactPointOn1(0);
        const Vec3 normal = manifold.mWorldSpaceNormal;
        g().contactEnterBuffer.insert(g().contactEnterBuffer.end(), {
            static_cast<float>(entityA), static_cast<float>(entityB),
            normal.GetX(), normal.GetY(), normal.GetZ(),
            static_cast<float>(point.GetX()), static_cast<float>(point.GetY()),
            static_cast<float>(point.GetZ()),
        });
        // Read before the solver responds. The normal points from the first into the second,
        // so closing is a positive speed.
        const Vec3 closing = body1.GetPointVelocity(point) - body2.GetPointVelocity(point);
        g().contactEnterSpeedBuffer.push_back(closing.Dot(normal));
        // A static or kinematic body contributes no inverse mass.
        const auto inverse = [](const Body& body) { return body.IsDynamic() ? body.GetMotionProperties()->GetInverseMass() : 0.0f; };
        const float both = inverse(body1) + inverse(body2);
        g().contactEnterMassBuffer.push_back(both > 0.0f ? 1.0f / both : std::numeric_limits<float>::infinity());
    }

    void OnContactRemoved(const SubShapeIDPair& pair) override {
        std::lock_guard<std::mutex> hold(lock_);
        const uint32_t a = pair.GetBody1ID().GetIndexAndSequenceNumber();
        const uint32_t b = pair.GetBody2ID().GetIndexAndSequenceNumber();
        const uint32_t entityA = entityOfBody(pair.GetBody1ID());
        const uint32_t entityB = entityOfBody(pair.GetBody2ID());
        if (entityA == 0 && entityB == 0) return;

        const bool aIsSensor = g().sensorBodies.count(a) != 0;
        const bool bIsSensor = g().sensorBodies.count(b) != 0;
        std::vector<float>& out = (aIsSensor || bIsSensor) ? g().sensorExitBuffer
                                                           : g().contactExitBuffer;
        if (aIsSensor || bIsSensor) {
            out.push_back(static_cast<float>(aIsSensor ? entityA : entityB));
            out.push_back(static_cast<float>(aIsSensor ? entityB : entityA));
        } else {
            out.push_back(static_cast<float>(entityA));
            out.push_back(static_cast<float>(entityB));
        }
    }

private:
    std::mutex lock_;
};

/// Sorts a buffer of `Width`-float records, lexicographically, carrying `followers` (one float per record) along.
template <size_t Width>
void sortRecords(std::vector<float>& records, std::vector<float>* follower1 = nullptr, std::vector<float>* follower2 = nullptr) {
    const size_t count = records.size() / Width;
    if (count < 2) return;
    std::vector<size_t> order(count);
    std::iota(order.begin(), order.end(), size_t{0});
    const auto key = [&](size_t i) {
        std::array<float, Width + 2> k{};
        for (size_t j = 0; j < Width; ++j) k[j] = records[i * Width + j];
        k[Width] = follower1 ? (*follower1)[i] : 0.0f;
        k[Width + 1] = follower2 ? (*follower2)[i] : 0.0f;
        return k;
    };
    std::stable_sort(order.begin(), order.end(), [&](size_t x, size_t y) { return key(x) < key(y); });
    std::vector<float> sorted(records.size());
    for (size_t r = 0; r < count; ++r) std::copy_n(records.begin() + static_cast<std::ptrdiff_t>(order[r] * Width), Width, sorted.begin() + static_cast<std::ptrdiff_t>(r * Width));
    records.swap(sorted);
    for (std::vector<float>* f : {follower1, follower2}) {
        if (!f) continue;
        std::vector<float> moved(count);
        for (size_t r = 0; r < count; ++r) moved[r] = (*f)[order[r]];
        f->swap(moved);
    }
}

/**
 * Orders a step's contact events by entities, then position: threads report them in
 * finishing order. The single-threaded web build sorts the same way.
 */
void sortContactEvents() {
    sortRecords<8>(g().contactEnterBuffer, &g().contactEnterSpeedBuffer, &g().contactEnterMassBuffer);
    sortRecords<2>(g().contactExitBuffer);
    sortRecords<2>(g().sensorEnterBuffer);
    sortRecords<2>(g().sensorExitBuffer);
}

/**
 * On a device, the cores beside the game and render threads, at most four, as in
 * PhysicsTaskPool.cpp; with fewer than two, the calling thread alone. Results do not
 * depend on the thread count. `ESTELLA_PHYSICS3D_WORKERS` overrides it for measuring.
 */
JobSystem* makeJobSystem() {
#ifndef __EMSCRIPTEN__
    int workers = std::clamp(static_cast<int>(std::thread::hardware_concurrency()) - 2, 0, 4);
    if (const char* forced = std::getenv("ESTELLA_PHYSICS3D_WORKERS")) workers = std::max(0, std::atoi(forced));
    // The calling thread works while it waits, so the pool is one smaller.
    if (workers >= 2) return new JobSystemThreadPool(cMaxPhysicsJobs, cMaxPhysicsBarriers, workers - 1);
#endif
    return new JobSystemSingleThreaded(cMaxPhysicsJobs);
}

ContactRecorder& recorder() {
    static ContactRecorder instance;
    return instance;
}

uint32_t addBody(uint32_t entity, const Ref<Shape>& shape, float px, float py, float pz,
                 float qx, float qy, float qz, float qw, const BodyMotion& how,
                 float friction, float restitution, int isSensor,
                 float cx = 0.0f, float cy = 0.0f, float cz = 0.0f, float mass = 0.0f) {
    if (!g().isValid()) return 0;
    // An offset collider goes in a translated wrapper, so the body and its pivot stay at the entity.
    Ref<Shape> placed = shape;
    // `> 0` is false for NaN, so an omitted offset means none.
    if (cx * cx + cy * cy + cz * cz > 0.0f) {
        const ShapeSettings::ShapeResult r = RotatedTranslatedShapeSettings(Vec3(cx, cy, cz), Quat::sIdentity(), shape).Create();
        if (r.IsValid()) placed = r.Get();
    }
    const EMotionType motionType = motionTypeOf(how.motion);
    BodyCreationSettings settings(placed, RVec3(px, py, pz), Quat(qx, qy, qz, qw).Normalized(),
                                  motionType, layerOf(motionType, how.layer));
    settings.mFriction = friction;
    settings.mRestitution = restitution;
    settings.mIsSensor = isSensor != 0;
    settings.mGravityFactor = how.gravityScale;
    settings.mLinearDamping = how.linearDamping;
    settings.mAngularDamping = how.angularDamping;
    if (mass > 0.0f && std::isfinite(mass) && motionType != EMotionType::Static) {
        settings.mOverrideMassProperties = EOverrideMassProperties::CalculateInertia;
        settings.mMassPropertiesOverride.mMass = mass;
    }
    if (how.fixedRotation != 0) {
        settings.mAllowedDOFs = EAllowedDOFs::TranslationX | EAllowedDOFs::TranslationY
                              | EAllowedDOFs::TranslationZ;
    }
    // Discrete collision lets a body crossing more than its thickness per step tunnel through walls.
    if (how.continuous != 0) settings.mMotionQuality = EMotionQuality::LinearCast;
    BodyInterface& bodies = g().system->GetBodyInterface();
    const BodyID id = bodies.CreateAndAddBody(
        settings, motionType == EMotionType::Static ? EActivation::DontActivate
                                                    : EActivation::Activate);
    if (id.IsInvalid()) return 0;
    g().entityOf[id.GetIndexAndSequenceNumber()] = entity;
    if (isSensor != 0) g().sensorBodies.insert(id.GetIndexAndSequenceNumber());
    return id.GetIndexAndSequenceNumber();
}

}  // namespace

extern "C" {

// World lifecycle

EMSCRIPTEN_KEEPALIVE
void physics3d_init(float gx, float gy, float gz, uint32_t maxBodies) {
    if (g().isValid()) return;
    RegisterDefaultAllocator();
    // Factory and type registry are process-wide: register them once.
    if (Factory::sInstance == nullptr) {
        Factory::sInstance = new Factory();
        RegisterTypes();
    }
    g().factory = Factory::sInstance;
    g().temp = new TempAllocatorImpl(TEMP_ARENA_BYTES);
    g().jobs = makeJobSystem();
    g().system = new PhysicsSystem();
    const uint32_t bodies = maxBodies > 0 ? maxBodies : 1024;
    g().system->Init(bodies, 0, bodies * 2, bodies * 2, g().broadPhaseLayers,
                     g().objectVsBroadPhase, g().objectPairs);
    g().system->SetGravity(Vec3(gx, gy, gz));
    g().system->SetContactListener(&recorder());
}

EMSCRIPTEN_KEEPALIVE
void physics3d_shutdown() {
    if (!g().isValid()) return;
    delete g().system;
    delete g().jobs;
    delete g().temp;
    g().system = nullptr;
    g().jobs = nullptr;
    g().temp = nullptr;
    g().characterVsCharacter.mCharacters.clear();
    g().characters.clear();
    g().sensorBodies.clear();
    g().contactEnterBuffer.clear();
    g().contactEnterSpeedBuffer.clear();
    g().contactEnterMassBuffer.clear();
    g().contactExitBuffer.clear();
    g().sensorEnterBuffer.clear();
    g().sensorExitBuffer.clear();
    g().entityOf.clear();
    g().transformBuffer.clear();
    g().queryBuffer.clear();
    // Factory and types stay registered for the next world.
}

EMSCRIPTEN_KEEPALIVE
int physics3d_isReady() { return g().isValid() ? 1 : 0; }

/** Both sides must agree. Set before bodies are registered: an ObjectLayer is fixed at creation. */
EMSCRIPTEN_KEEPALIVE
void physics3d_setLayerMask(uint32_t layer, uint32_t mask) {
    if (layer < esengine::physics3d::Layers::COUNT) {
        esengine::physics3d::layerMatrix().masks[layer] = mask;
    }
}

EMSCRIPTEN_KEEPALIVE
void physics3d_setSolver(int velocityIterations, int positionIterations, int allowSleep,
                         float bounceThreshold) {
    if (!g().isValid()) return;
    // Start from Jolt's defaults, so a setting cleared to 0 returns to Jolt's value.
    const PhysicsSettings jolt;
    PhysicsSettings settings = g().system->GetPhysicsSettings();
    settings.mNumVelocitySteps = velocityIterations > 0 ? static_cast<JPH::uint>(velocityIterations) : jolt.mNumVelocitySteps;
    settings.mNumPositionSteps = positionIterations > 0 ? static_cast<JPH::uint>(positionIterations) : jolt.mNumPositionSteps;
    settings.mAllowSleeping = allowSleep != 0;
    settings.mMinVelocityForRestitution = bounceThreshold > 0.0f ? bounceThreshold : jolt.mMinVelocityForRestitution;
    g().system->SetPhysicsSettings(settings);
}

EMSCRIPTEN_KEEPALIVE
void physics3d_step(float dt, int collisionSteps) {
    if (!g().isValid() || dt <= 0.0f) return;
    // The last step's character hits have been read.
    if (g().characterHitsStale) g().characterHitBuffer.clear();
    g().solverStep = dt / static_cast<float>(std::max(collisionSteps, 1));
    // Cleared before the step: the listener fires during Update.
    g().contactEnterBuffer.clear();
    g().contactEnterSpeedBuffer.clear();
    g().contactEnterMassBuffer.clear();
    g().contactExitBuffer.clear();
    g().sensorEnterBuffer.clear();
    g().sensorExitBuffer.clear();
    g().system->Update(dt, collisionSteps > 0 ? collisionSteps : 1, g().temp, g().jobs);
    sortContactEvents();

    BodyIDVector active;
    g().system->GetActiveBodies(EBodyType::RigidBody, active);
    // In id order: threads activate bodies in arbitrary order.
    std::sort(active.begin(), active.end(),
              [](const BodyID& a, const BodyID& b) { return a.GetIndexAndSequenceNumber() < b.GetIndexAndSequenceNumber(); });
    const BodyInterface& bodies = g().system->GetBodyInterfaceNoLock();
    std::vector<float>& out = g().transformBuffer;
    out.clear();
    out.reserve(active.size() * 8);
    for (const BodyID& id : active) {
        auto owner = g().entityOf.find(id.GetIndexAndSequenceNumber());
        if (owner == g().entityOf.end()) continue;
        RVec3 position;
        Quat rotation;
        bodies.GetPositionAndRotation(id, position, rotation);
        out.push_back(static_cast<float>(owner->second));
        out.push_back(static_cast<float>(position.GetX()));
        out.push_back(static_cast<float>(position.GetY()));
        out.push_back(static_cast<float>(position.GetZ()));
        out.push_back(rotation.GetX());
        out.push_back(rotation.GetY());
        out.push_back(rotation.GetZ());
        out.push_back(rotation.GetW());
    }
    g().characterHitsStale = true;
}

/// Rebuilds the broad-phase tree: once after a level's static geometry is in, never per frame.
EMSCRIPTEN_KEEPALIVE
void physics3d_optimize() {
    if (g().isValid()) g().system->OptimizeBroadPhase();
}

// Bodies

/// Each primitive is 11 floats: kind, dimensions.xyz, offset.xyz, rotation.xyzw.
/// The compound remains ONE body, so children cannot separate under gravity.
EMSCRIPTEN_KEEPALIVE
uint32_t physics3d_addCompound(uint32_t entity, uintptr_t partsPtr, uint32_t count,
                               float px, float py, float pz, float qx, float qy, float qz, float qw,
                               int motion, float gravityScale, float linearDamping, float angularDamping,
                               int fixedRotation, uint32_t layer, int continuous,
                               float friction, float restitution, int isSensor, float mass) {
    if (!g().isValid() || partsPtr == 0 || count == 0 || count > 16384) return 0;
    const float* parts = reinterpret_cast<const float*>(partsPtr);
    StaticCompoundShapeSettings settings;
    for (uint32_t i = 0; i < count; ++i) {
        const float* p = parts + i * 11;
        for (uint32_t j = 0; j < 11; ++j) if (!std::isfinite(p[j])) return 0;
        Ref<Shape> shape;
        if (p[0] == 0 && p[1] > 0 && p[2] > 0 && p[3] > 0) {
            const float convex = std::min(0.05f, std::min(p[1], std::min(p[2], p[3])) * 0.1f);
            shape = new BoxShape(Vec3(p[1], p[2], p[3]), convex);
        } else if (p[0] == 1 && p[1] > 0) shape = new SphereShape(p[1]);
        else if (p[0] == 2 && p[1] > 0 && p[2] >= 0) {
            if (p[2] == 0) shape = new SphereShape(p[1]);
            else shape = new CapsuleShape(p[2], p[1]);
        } else return 0;
        Quat rotation(p[7], p[8], p[9], p[10]);
        if (rotation.LengthSq() < 1.0e-12f) return 0;
        settings.AddShape(Vec3(p[4], p[5], p[6]), rotation.Normalized(), shape);
    }
    const auto result = settings.Create();
    if (result.HasError()) return 0;
    return addBody(entity, result.Get(), px, py, pz, qx, qy, qz, qw,
        {motion, gravityScale, linearDamping, angularDamping, fixedRotation, layer, continuous},
        friction, restitution, isSensor, 0, 0, 0, mass);
}

EMSCRIPTEN_KEEPALIVE
uint32_t physics3d_addBox(uint32_t entity, float hx, float hy, float hz,
                          float px, float py, float pz,
                          float qx, float qy, float qz, float qw,
                          int motion, float gravityScale, float linearDamping,
                          float angularDamping, int fixedRotation, uint32_t layer,
                          int continuous, float friction, float restitution, int isSensor,
                          float cx, float cy, float cz) {
    return addBody(entity, new BoxShape(Vec3(hx, hy, hz)), px, py, pz, qx, qy, qz, qw,
                   {motion, gravityScale, linearDamping, angularDamping, fixedRotation, layer,
                    continuous},
                   friction, restitution, isSensor, cx, cy, cz);
}

EMSCRIPTEN_KEEPALIVE
uint32_t physics3d_addSphere(uint32_t entity, float radius,
                             float px, float py, float pz,
                             float qx, float qy, float qz, float qw,
                             int motion, float gravityScale, float linearDamping,
                             float angularDamping, int fixedRotation, uint32_t layer,
                             int continuous, float friction, float restitution, int isSensor,
                          float cx, float cy, float cz) {
    return addBody(entity, new SphereShape(radius), px, py, pz, qx, qy, qz, qw,
                   {motion, gravityScale, linearDamping, angularDamping, fixedRotation, layer,
                    continuous},
                   friction, restitution, isSensor, cx, cy, cz);
}

/// The capsule is `2*halfHeight + 2*radius` tall, as CapsuleCollider2D.
EMSCRIPTEN_KEEPALIVE
uint32_t physics3d_addCapsule(uint32_t entity, float radius, float halfHeight,
                              float px, float py, float pz,
                              float qx, float qy, float qz, float qw,
                              int motion, float gravityScale, float linearDamping,
                              float angularDamping, int fixedRotation, uint32_t layer,
                              int continuous, float friction, float restitution, int isSensor,
                          float cx, float cy, float cz) {
    return addBody(entity, new CapsuleShape(halfHeight, radius), px, py, pz, qx, qy, qz, qw,
                   {motion, gravityScale, linearDamping, angularDamping, fixedRotation, layer,
                    continuous},
                   friction, restitution, isSensor, cx, cy, cz);
}

/**
 * Always static: Jolt cannot give a triangle soup an inertia tensor.
 * @param vertexPtr `vertexCount * 3` floats, in metres, in the body's own space.
 * @param indexPtr `indexCount` uint32 indices; must be a triangle list.
 */
EMSCRIPTEN_KEEPALIVE
uint32_t physics3d_addMeshBody(uint32_t entity, uintptr_t vertexPtr, uint32_t vertexCount,
                               uintptr_t indexPtr, uint32_t indexCount,
                               float px, float py, float pz,
                               float qx, float qy, float qz, float qw,
                               uint32_t layer, float friction, float restitution) {
    if (!g().isValid() || vertexCount == 0 || indexCount < 3 || indexCount % 3 != 0) return 0;
    const float* positions = reinterpret_cast<const float*>(vertexPtr);
    const uint32_t* indices = reinterpret_cast<const uint32_t*>(indexPtr);
    if (positions == nullptr || indices == nullptr) return 0;

    VertexList vertices;
    vertices.reserve(vertexCount);
    for (uint32_t i = 0; i < vertexCount; ++i) {
        vertices.push_back(Float3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
    }
    IndexedTriangleList triangles;
    triangles.reserve(indexCount / 3);
    for (uint32_t i = 0; i + 2 < indexCount; i += 3) {
        if (indices[i] >= vertexCount || indices[i + 1] >= vertexCount
            || indices[i + 2] >= vertexCount) {
            return 0;
        }
        triangles.push_back(IndexedTriangle(indices[i], indices[i + 1], indices[i + 2], 0));
    }

    MeshShapeSettings settings(std::move(vertices), std::move(triangles));
    settings.SetEmbedded();
    ShapeSettings::ShapeResult shape = settings.Create();
    if (shape.HasError()) return 0;
    return addBody(entity, shape.Get(), px, py, pz, qx, qy, qz, qw,
                   {0, 1.0f, 0.0f, 0.0f, 0, layer}, friction, restitution, 0);
}

/**
 * The hull is how imported geometry becomes a dynamic body; a mesh collider is always static.
 * @param vertexPtr `vertexCount * 3` floats, in metres, in the body's own space.
 */
EMSCRIPTEN_KEEPALIVE
uint32_t physics3d_addConvexBody(uint32_t entity, uintptr_t vertexPtr, uint32_t vertexCount,
                                 float px, float py, float pz,
                                 float qx, float qy, float qz, float qw,
                                 int motion, float gravityScale, float linearDamping,
                                 float angularDamping, int fixedRotation, uint32_t layer,
                                 int continuous, float friction, float restitution,
                                 int isSensor) {
    if (!g().isValid() || vertexCount < 4) return 0;
    const float* positions = reinterpret_cast<const float*>(vertexPtr);
    if (positions == nullptr) return 0;

    Array<Vec3> points;
    points.reserve(vertexCount);
    for (uint32_t i = 0; i < vertexCount; ++i) {
        points.push_back(Vec3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
    }
    ConvexHullShapeSettings settings(points);
    settings.SetEmbedded();
    ShapeSettings::ShapeResult shape = settings.Create();
    // Coplanar or coincident points have no hull; a shapeless body would fall forever.
    if (shape.HasError()) return 0;
    return addBody(entity, shape.Get(), px, py, pz, qx, qy, qz, qw,
                   {motion, gravityScale, linearDamping, angularDamping, fixedRotation, layer,
                    continuous},
                   friction, restitution, isSensor);
}

EMSCRIPTEN_KEEPALIVE
void physics3d_removeBody(uint32_t bodyId) {
    if (!g().isValid() || bodyId == 0) return;
    const BodyID id(bodyId);
    BodyInterface& bodies = g().system->GetBodyInterface();
    bodies.RemoveBody(id);
    bodies.DestroyBody(id);
    g().entityOf.erase(bodyId);
    g().sensorBodies.erase(bodyId);
}

EMSCRIPTEN_KEEPALIVE
void physics3d_setTransform(uint32_t bodyId, float px, float py, float pz,
                            float qx, float qy, float qz, float qw) {
    if (!g().isValid() || bodyId == 0) return;
    g().system->GetBodyInterface().SetPositionAndRotation(
        BodyID(bodyId), RVec3(px, py, pz), Quat(qx, qy, qz, qw).Normalized(),
        EActivation::Activate);
}

EMSCRIPTEN_KEEPALIVE
void physics3d_setLinearVelocity(uint32_t bodyId, float vx, float vy, float vz) {
    if (!g().isValid() || bodyId == 0) return;
    g().system->GetBodyInterface().SetLinearVelocity(BodyID(bodyId), Vec3(vx, vy, vz));
}

EMSCRIPTEN_KEEPALIVE
void physics3d_setMass(uint32_t bodyId, float mass) {
    if (!g().isValid() || bodyId == 0 || !(mass > 0.0f) || !std::isfinite(mass)) return;
    const BodyLockWrite lock(g().system->GetBodyLockInterface(), BodyID(bodyId));
    if (!lock.Succeeded() || !lock.GetBody().IsDynamic()) return;
    Body& body = lock.GetBody();
    // Scales the density-derived mass properties, inertia included.
    MassProperties props = body.GetShape()->GetMassProperties();
    props.ScaleToMass(mass);
    MotionProperties* motion = body.GetMotionProperties();
    motion->SetMassProperties(motion->GetAllowedDOFs(), props);
}

/// Writes (px,py,pz, qx,qy,qz,qw, vx,vy,vz) into the query buffer; 0 when the body is gone.
EMSCRIPTEN_KEEPALIVE
int physics3d_getBodyState(uint32_t bodyId) {
    if (!g().isValid() || bodyId == 0) return 0;
    const BodyInterface& bodies = g().system->GetBodyInterface();
    const BodyID id(bodyId);
    if (!bodies.IsAdded(id)) return 0;
    RVec3 position;
    Quat rotation;
    bodies.GetPositionAndRotation(id, position, rotation);
    const Vec3 velocity = bodies.GetLinearVelocity(id);
    g().queryBuffer = {
        static_cast<float>(position.GetX()), static_cast<float>(position.GetY()),
        static_cast<float>(position.GetZ()), rotation.GetX(), rotation.GetY(),
        rotation.GetZ(), rotation.GetW(), velocity.GetX(), velocity.GetY(), velocity.GetZ(),
    };
    return 1;
}

/// Writes (mass kg, world angular velocity rad/s); 0 when the body is gone, static or kinematic.
EMSCRIPTEN_KEEPALIVE
int physics3d_getBodyDynamics(uint32_t bodyId) {
    if (!g().isValid() || bodyId == 0) return 0;
    const BodyLockRead lock(g().system->GetBodyLockInterface(), BodyID(bodyId));
    if (!lock.Succeeded() || !lock.GetBody().IsDynamic()) return 0;
    const Body& body = lock.GetBody();
    const float inverseMass = body.GetMotionProperties()->GetInverseMass();
    if (!(inverseMass > 0.0f)) return 0;
    const Vec3 spin = body.GetAngularVelocity();
    g().queryBuffer = { 1.0f / inverseMass, spin.GetX(), spin.GetY(), spin.GetZ() };
    return 1;
}

/// Wakes a sleeping body.
EMSCRIPTEN_KEEPALIVE
void physics3d_addForce(uint32_t bodyId, float fx, float fy, float fz, float px, float py, float pz) {
    if (!g().isValid() || bodyId == 0) return;
    // A NaN point means the centre of mass.
    if (std::isfinite(px) && std::isfinite(py) && std::isfinite(pz)) g().system->GetBodyInterface().AddForce(BodyID(bodyId), Vec3(fx, fy, fz), RVec3(px, py, pz));
    else g().system->GetBodyInterface().AddForce(BodyID(bodyId), Vec3(fx, fy, fz));
}

EMSCRIPTEN_KEEPALIVE
void physics3d_addImpulse(uint32_t bodyId, float ix, float iy, float iz, float px, float py, float pz) {
    if (!g().isValid() || bodyId == 0) return;
    BodyInterface& bodies = g().system->GetBodyInterface();
    if (bodies.GetMotionType(BodyID(bodyId)) != EMotionType::Dynamic) return;
    if (std::isfinite(px) && std::isfinite(py) && std::isfinite(pz)) bodies.AddImpulse(BodyID(bodyId), Vec3(ix, iy, iz), RVec3(px, py, pz));
    else bodies.AddImpulse(BodyID(bodyId), Vec3(ix, iy, iz));
}

EMSCRIPTEN_KEEPALIVE
void physics3d_addAngularImpulse(uint32_t bodyId, float ix, float iy, float iz) {
    if (!g().isValid() || bodyId == 0) return;
    BodyInterface& bodies = g().system->GetBodyInterface();
    if (bodies.GetMotionType(BodyID(bodyId)) != EMotionType::Dynamic) return;
    bodies.AddAngularImpulse(BodyID(bodyId), Vec3(ix, iy, iz));
}

EMSCRIPTEN_KEEPALIVE
void physics3d_setAngularVelocity(uint32_t bodyId, float wx, float wy, float wz) {
    if (!g().isValid() || bodyId == 0) return;
    BodyInterface& bodies = g().system->GetBodyInterface();
    if (bodies.GetMotionType(BodyID(bodyId)) == EMotionType::Static) return;
    bodies.SetAngularVelocity(BodyID(bodyId), Vec3(wx, wy, wz));
    bodies.ActivateBody(BodyID(bodyId));
}

EMSCRIPTEN_KEEPALIVE
void physics3d_setGravity(float gx, float gy, float gz) {
    if (!g().isValid()) return;
    g().system->SetGravity(Vec3(gx, gy, gz));
}

EMSCRIPTEN_KEEPALIVE
void physics3d_setAwake(uint32_t bodyId, int awake) {
    if (!g().isValid() || bodyId == 0) return;
    BodyInterface& bodies = g().system->GetBodyInterface();
    if (bodies.GetMotionType(BodyID(bodyId)) == EMotionType::Static) return;
    if (awake) bodies.ActivateBody(BodyID(bodyId)); else bodies.DeactivateBody(BodyID(bodyId));
}

EMSCRIPTEN_KEEPALIVE
int physics3d_isAwake(uint32_t bodyId) {
    if (!g().isValid() || bodyId == 0) return 0;
    return g().system->GetBodyInterface().IsActive(BodyID(bodyId)) ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
int physics3d_getBodyMassData(uint32_t bodyId) {
    if (!g().isValid() || bodyId == 0) return 0;
    const BodyLockRead lock(g().system->GetBodyLockInterface(), BodyID(bodyId));
    if (!lock.Succeeded() || !lock.GetBody().IsDynamic()) return 0;
    const Body& body = lock.GetBody();
    const MotionProperties* motion = body.GetMotionProperties();
    const float inverseMass = motion->GetInverseMass();
    if (!(inverseMass > 0.0f)) return 0;
    const RVec3 centre = body.GetCenterOfMassPosition();
    // About the body's own axes, not Jolt's principal ones (which it orders freely): the
    // moment is the inverse of the inverse-inertia along that axis.
    const Mat44 inverse = motion->GetLocalSpaceInverseInertia();
    const auto moment = [](float i) { return i > 0.0f ? 1.0f / i : std::numeric_limits<float>::infinity(); };
    g().queryBuffer = { 1.0f / inverseMass,
                        static_cast<float>(centre.GetX()), static_cast<float>(centre.GetY()), static_cast<float>(centre.GetZ()),
                        moment(inverse(0, 0)), moment(inverse(1, 1)), moment(inverse(2, 2)) };
    return 1;
}

EMSCRIPTEN_KEEPALIVE
void physics3d_addTorque(uint32_t bodyId, float tx, float ty, float tz) {
    if (!g().isValid() || bodyId == 0) return;
    g().system->GetBodyInterface().AddTorque(BodyID(bodyId), Vec3(tx, ty, tz));
}

// Characters

/**
 * @param maxSlope Steepest ground the character can stand on, in radians.
 * @return the character id, or 0 when there is no world.
 */
EMSCRIPTEN_KEEPALIVE
uint32_t physics3d_addCharacter(uint32_t entity, float radius, float halfHeight,
                                float px, float py, float pz, float maxSlope, float mass,
                                uint32_t layer, float pushForce) {
    if (!g().isValid()) return 0;
    Ref<CharacterVirtualSettings> settings = new CharacterVirtualSettings();
    settings->mShape = new CapsuleShape(halfHeight, radius);
    settings->mMaxSlopeAngle = maxSlope;
    settings->mMass = mass;
    // The force a swept character may spend shoving what it walks into.
    settings->mMaxStrength = pushForce;
    // Without it a contact anywhere on the capsule, the top included, reads as ground.
    settings->mSupportingVolume = Plane(Vec3::sAxisY(), -radius);
    auto character = std::make_unique<CharacterVirtual>(
        settings, RVec3(px, py, pz), Quat::sIdentity(), g().system);
    // Brute force, Jolt's only option; cheap at authored crowd sizes.
    character->SetCharacterVsCharacterCollision(&g().characterVsCharacter);
    g().characterVsCharacter.Add(character.get());
    const uint32_t id = g().nextCharacterId++;
    g().characterLayers[id] = layer;
    g().characters[id] = std::move(character);
    g().entityOf[id | CHARACTER_ID_TAG] = entity;
    return id;
}

EMSCRIPTEN_KEEPALIVE
void physics3d_removeCharacter(uint32_t characterId) {
    auto found = g().characters.find(characterId);
    if (found != g().characters.end()) g().characterVsCharacter.Remove(found->second.get());
    g().characters.erase(characterId);
    g().characterLayers.erase(characterId);
    g().characterTouching.erase(characterId);
    g().characterFrames.erase(characterId);
    g().entityOf.erase(characterId | CHARACTER_ID_TAG);
}

/**
 * ExtendedUpdate adds stick-to-floor and walk-stairs: without them a character stops
 * at a 10 cm step and launches off slopes it walks down.
 * Writes (px,py,pz, groundState, nx,ny,nz, vx,vy,vz) to the query buffer.
 */
/// New touches on this move only, with closing speed and effective mass as body contacts report them.
static void noteCharacterMeetings(uint32_t characterId, const CharacterVirtual& character, Vec3Arg velocity) {
    if (g().characterHitsStale) { g().characterHitBuffer.clear(); g().characterHitsStale = false; }
    std::vector<uint32_t>& touching = g().characterTouching[characterId];
    std::vector<uint32_t> now;
    const auto self = g().entityOf.find(characterId | CHARACTER_ID_TAG);
    const float own = character.GetMass() > 0.0f ? 1.0f / character.GetMass() : 0.0f;
    for (const auto& contact : character.GetActiveContacts()) {
        if (!contact.mHadCollision || contact.mWasDiscarded || contact.mBodyB.IsInvalid()) continue;
        const uint32_t key = contact.mBodyB.GetIndexAndSequenceNumber();
        if (std::find(now.begin(), now.end(), key) != now.end()) continue;
        now.push_back(key);
        if (std::find(touching.begin(), touching.end(), key) != touching.end()) continue;
        float other = 0.0f;
        {
            const BodyLockRead lock(g().system->GetBodyLockInterface(), contact.mBodyB);
            if (lock.Succeeded() && lock.GetBody().IsDynamic()) other = lock.GetBody().GetMotionProperties()->GetInverseMass();
        }
        const float both = own + other;
        const auto owner = g().entityOf.find(key);
        // The normal points toward the character, so closing is moving against it.
        const float closing = -(velocity - contact.mLinearVelocity).Dot(contact.mContactNormal);
        g().characterHitBuffer.insert(g().characterHitBuffer.end(), {
            self == g().entityOf.end() ? 0.0f : static_cast<float>(self->second),
            owner == g().entityOf.end() ? 0.0f : static_cast<float>(owner->second),
            static_cast<float>(contact.mPosition.GetX()), static_cast<float>(contact.mPosition.GetY()), static_cast<float>(contact.mPosition.GetZ()),
            contact.mContactNormal.GetX(), contact.mContactNormal.GetY(), contact.mContactNormal.GetZ(),
            std::max(closing, 0.0f), both > 0.0f ? 1.0f / both : std::numeric_limits<float>::infinity(),
        });
    }
    touching.swap(now);
}

/// Metres per second along up below which a requested move is a walk, not a jump or dive.
static constexpr float WALK_ALONG_UP = 1.0e-5f;

EMSCRIPTEN_KEEPALIVE
void physics3d_moveCharacter(uint32_t characterId, float vx, float vy, float vz,
                             float dt, float stepUp, float stepDown) {
    g().queryBuffer.clear();
    auto found = g().characters.find(characterId);
    if (!g().isValid() || found == g().characters.end()) return;
    CharacterVirtual& character = *found->second;
    // A planet's up and gravity where one was set, else +Y and the world's.
    const auto frame = g().characterFrames.find(characterId);
    const Vec3 up = frame == g().characterFrames.end() ? Vec3::sAxisY() : frame->second.up;
    const Vec3 gravity = frame == g().characterFrames.end() ? g().system->GetGravity() : frame->second.gravity;

    // A CharacterVirtual does not fall on its own; its gravity only pushes on what it
    // stands on. The vertical speed is carried here, so 0 means walk, not hover.
    const Vec3 asked(vx, vy, vz);
    const float along = asked.Dot(up);
    const Vec3 planar = asked - up * along;
    float vertical = character.GetLinearVelocity().Dot(up);
    // The threshold absorbs float rounding along a turned up.
    if (std::abs(along) > WALK_ALONG_UP) {
        vertical = along;
    } else if (character.GetGroundState() == CharacterVirtual::EGroundState::OnGround) {
        vertical = 0.0f;
    } else {
        vertical += gravity.Dot(up) * dt;
    }
    character.SetLinearVelocity(planar + up * vertical);
    // ExtendedUpdate does not rewrite the velocity, so the reached velocity is the
    // ground covered over dt.
    const RVec3 startedAt = character.GetPosition();
    CharacterVirtual::ExtendedUpdateSettings settings;
    settings.mWalkStairsStepUp = up * stepUp;
    settings.mStickToFloorStepDown = up * -stepDown;
    const ObjectLayer objectLayer = esengine::physics3d::Layers::of(
        g().characterLayers.count(characterId) ? g().characterLayers[characterId] : 0, true);
    character.ExtendedUpdate(dt, gravity, settings,
                             g().system->GetDefaultBroadPhaseLayerFilter(objectLayer),
                             g().system->GetDefaultLayerFilter(objectLayer),
                             {}, {}, *g().temp);

    noteCharacterMeetings(characterId, character, planar + up * vertical);

    const RVec3 position = character.GetPosition();
    const Vec3 normal = character.GetGroundNormal();
    // Reached, not requested: a character pushing a wall covers no ground.
    const Vec3 velocity = dt > 0.0f
        ? Vec3((position - startedAt) / dt)
        : Vec3::sZero();
    g().queryBuffer = {
        static_cast<float>(position.GetX()), static_cast<float>(position.GetY()),
        static_cast<float>(position.GetZ()),
        static_cast<float>(character.GetGroundState()),
        normal.GetX(), normal.GetY(), normal.GetZ(),
        velocity.GetX(), velocity.GetY(), velocity.GetZ(),
    };
}

/**
 * Teleports and clears velocity: a CharacterVirtual keeps its vertical speed between
 * steps, so one placed mid-fall would drive through the floor.
 */
EMSCRIPTEN_KEEPALIVE
void physics3d_setCharacterPosition(uint32_t characterId, float px, float py, float pz) {
    auto found = g().characters.find(characterId);
    if (found == g().characters.end()) return;
    found->second->SetPosition(RVec3(px, py, pz));
    found->second->SetLinearVelocity(Vec3::sZero());
}

/**
 * Gives a character its own up and gravity (m/s^2), such as a planet's: the capsule,
 * slopes, steps and floor follow `up`. A zero `up` restores +Y and the world's gravity.
 */
EMSCRIPTEN_KEEPALIVE
void physics3d_setCharacterFrame(uint32_t characterId, float ux, float uy, float uz, float gx, float gy, float gz) {
    auto found = g().characters.find(characterId);
    if (found == g().characters.end()) return;
    CharacterVirtual& character = *found->second;
    const Vec3 raw(ux, uy, uz);
    if (raw.LengthSq() < 1.0e-12f) {
        g().characterFrames.erase(characterId);
        character.SetUp(Vec3::sAxisY());
        character.SetRotation(Quat::sIdentity());
        return;
    }
    const Vec3 up = raw.Normalized();
    g().characterFrames[characterId] = {up, Vec3(gx, gy, gz)};
    character.SetUp(up);
    // The least rotation taking the shape's Y axis to up.
    character.SetRotation(Quat::sFromTo(Vec3::sAxisY(), up));
}

// Queries

namespace {

/// A zero mask means every layer, not none: an unfiltered caller wants everything.
class MaskLayerFilter final : public ObjectLayerFilter {
public:
    explicit MaskLayerFilter(uint32_t mask) : mask_(mask == 0 ? 0xFFFFFFFFu : mask) {}
    bool ShouldCollide(ObjectLayer layer) const override {
        return (mask_ & (1u << esengine::physics3d::Layers::indexOf(layer))) != 0;
    }
private:
    uint32_t mask_;
};

void pushEntityHit(uint32_t entity, RVec3Arg point) {
    g().queryBuffer.push_back(static_cast<float>(entity));
    g().queryBuffer.push_back(static_cast<float>(point.GetX()));
    g().queryBuffer.push_back(static_cast<float>(point.GetY()));
    g().queryBuffer.push_back(static_cast<float>(point.GetZ()));
}

void pushHit(const BodyID& id, RVec3Arg point) {
    auto owner = g().entityOf.find(id.GetIndexAndSequenceNumber());
    pushEntityHit(owner == g().entityOf.end() ? 0u : owner->second, point);
}

/// A mask of 0 passes every layer.
bool layerPasses(uint32_t mask, uint32_t layerIndex) {
    return ((mask == 0 ? 0xFFFFFFFFu : mask) & (1u << layerIndex)) != 0;
}

/**
 * Characters are not in the world, so the narrow phase cannot find them. Overlap only:
 * rays have their own consumers (line of sight, camera booms).
 */
int collideCharacters(const Shape* shape, RMat44Arg transform,
                      const CollideShapeSettings& settings, uint32_t layerMask) {
    int found = 0;
    for (const auto& entry : g().characters) {
        const auto layer = g().characterLayers.find(entry.first);
        if (!layerPasses(layerMask, layer == g().characterLayers.end() ? 0u : layer->second)) {
            continue;
        }
        const auto owner = g().entityOf.find(entry.first | CHARACTER_ID_TAG);
        if (owner == g().entityOf.end()) continue;

        ClosestHitCollisionCollector<CollideShapeCollector> collector;
        CollisionDispatch::sCollideShapeVsShape(
            shape, entry.second->GetShape(),
            Vec3::sReplicate(1.0f), Vec3::sReplicate(1.0f),
            transform, entry.second->GetCenterOfMassTransform(),
            SubShapeIDCreator(), SubShapeIDCreator(), settings, collector);
        if (!collector.HadHit()) continue;
        pushEntityHit(owner->second, collector.mHit.mContactPointOn2);
        found++;
    }
    return found;
}

int collideShapePlaced(const Shape* shape, RMat44Arg transform, uint32_t layerMask) {
    g().queryBuffer.clear();
    if (!g().isValid() || shape == nullptr) return 0;
    AllHitCollisionCollector<CollideShapeCollector> collector;
    const CollideShapeSettings settings;
    const MaskLayerFilter filter(layerMask);
    g().system->GetNarrowPhaseQuery().CollideShape(
        shape, Vec3::sReplicate(1.0f), transform, settings, RVec3::sZero(), collector,
        {}, filter);
    for (const CollideShapeResult& hit : collector.mHits) {
        pushHit(hit.mBodyID2, hit.mContactPointOn2);
    }
    return static_cast<int>(collector.mHits.size())
        + collideCharacters(shape, transform, settings, layerMask);
}

int collideShape(const Shape* shape, float px, float py, float pz, uint32_t layerMask) {
    return collideShapePlaced(shape, RMat44::sTranslation(RVec3(px, py, pz)), layerMask);
}

/// A turn that is not one - zero, or not a number - is no turn.
Quat unitTurn(float qx, float qy, float qz, float qw) {
    const Quat q(qx, qy, qz, qw);
    const float length = q.Length();
    return std::isfinite(length) && length > 1e-6f ? q / length : Quat::sIdentity();
}

}  // namespace

/** Writes (entity, px,py,pz) per hit into the query buffer and returns the count. */
EMSCRIPTEN_KEEPALIVE
int physics3d_overlapSphere(float px, float py, float pz, float radius, uint32_t layerMask) {
    if (radius <= 0.0f) { g().queryBuffer.clear(); return 0; }
    const SphereShape shape(radius);
    return collideShape(&shape, px, py, pz, layerMask);
}

EMSCRIPTEN_KEEPALIVE
int physics3d_overlapBox(float px, float py, float pz, float hx, float hy, float hz,
                         uint32_t layerMask) {
    if (hx <= 0.0f || hy <= 0.0f || hz <= 0.0f) { g().queryBuffer.clear(); return 0; }
    const BoxShape shape(Vec3(hx, hy, hz));
    return collideShape(&shape, px, py, pz, layerMask);
}

EMSCRIPTEN_KEEPALIVE
int physics3d_overlapTurnedBox(float px, float py, float pz, float hx, float hy, float hz,
                               float qx, float qy, float qz, float qw, uint32_t layerMask) {
    if (!(hx > 0.0f) || !(hy > 0.0f) || !(hz > 0.0f)) { g().queryBuffer.clear(); return 0; }
    const BoxShape shape(Vec3(hx, hy, hz), std::min({0.05f, hx, hy, hz}));
    return collideShapePlaced(&shape, RMat44::sRotationTranslation(unitTurn(qx, qy, qz, qw), RVec3(px, py, pz)), layerMask);
}

/** Writes (entity, fraction, px,py,pz, nx,ny,nz); returns 0 for a clear path. */
static int castShapeQuery(const Shape& shape, RMat44Arg start, Vec3Arg direction, uint32_t layerMask);

EMSCRIPTEN_KEEPALIVE
int physics3d_sphereCast(float px, float py, float pz, float radius,
                         float dx, float dy, float dz, uint32_t layerMask) {
    g().queryBuffer.clear();
    if (!g().isValid() || radius <= 0.0f) return 0;
    const SphereShape shape(radius);
    return castShapeQuery(shape, RMat44::sTranslation(RVec3(px, py, pz)), Vec3(dx, dy, dz), layerMask);
}

/// A turn that is not one - zero, or not a number - is no turn.
static Quat turnOf(float qx, float qy, float qz, float qw) {
    const Quat q(qx, qy, qz, qw);
    const float length = q.Length();
    return std::isfinite(length) && length > 1e-6f ? q / length : Quat::sIdentity();
}

EMSCRIPTEN_KEEPALIVE
int physics3d_boxCast(float px, float py, float pz, float hx, float hy, float hz,
                      float qx, float qy, float qz, float qw, float dx, float dy, float dz, uint32_t layerMask) {
    g().queryBuffer.clear();
    if (!g().isValid() || !(hx > 0.0f) || !(hy > 0.0f) || !(hz > 0.0f)) return 0;
    // The convex radius is capped by the thinnest side, so a thin box stays a box.
    const BoxShape shape(Vec3(hx, hy, hz), std::min({0.05f, hx, hy, hz}));
    return castShapeQuery(shape, RMat44::sRotationTranslation(turnOf(qx, qy, qz, qw), RVec3(px, py, pz)), Vec3(dx, dy, dz), layerMask);
}

EMSCRIPTEN_KEEPALIVE
int physics3d_capsuleCast(float px, float py, float pz, float radius, float halfHeight,
                          float qx, float qy, float qz, float qw, float dx, float dy, float dz, uint32_t layerMask) {
    g().queryBuffer.clear();
    if (!g().isValid() || !(radius > 0.0f) || !(halfHeight >= 0.0f)) return 0;
    if (halfHeight == 0.0f) return physics3d_sphereCast(px, py, pz, radius, dx, dy, dz, layerMask);
    const CapsuleShape shape(halfHeight, radius);
    return castShapeQuery(shape, RMat44::sRotationTranslation(turnOf(qx, qy, qz, qw), RVec3(px, py, pz)), Vec3(dx, dy, dz), layerMask);
}

/// Writes the first hit as (entity, fraction, px,py,pz, nx,ny,nz); 1 for a hit.
static int castShapeQuery(const Shape& shape, RMat44Arg start, Vec3Arg direction, uint32_t layerMask) {
    const RShapeCast cast(&shape, Vec3::sReplicate(1.0f), start, direction);
    ClosestHitCollisionCollector<CastShapeCollector> collector;
    const ShapeCastSettings settings;
    const MaskLayerFilter filter(layerMask);
    g().system->GetNarrowPhaseQuery().CastShape(cast, settings, RVec3::sZero(), collector,
                                                {}, filter);
    if (!collector.HadHit()) return 0;

    const ShapeCastResult& hit = collector.mHit;
    auto owner = g().entityOf.find(hit.mBodyID2.GetIndexAndSequenceNumber());
    const RVec3 point = hit.mContactPointOn2;
    const Vec3 normal = -hit.mPenetrationAxis.Normalized();
    g().queryBuffer = {
        owner == g().entityOf.end() ? 0.0f : static_cast<float>(owner->second),
        hit.mFraction,
        static_cast<float>(point.GetX()), static_cast<float>(point.GetY()),
        static_cast<float>(point.GetZ()),
        normal.GetX(), normal.GetY(), normal.GetZ(),
    };
    return 1;
}

/// Writes the nearest hit as (entity, fraction, px,py,pz, nx,ny,nz) and returns 1; 0 and empty on a miss.
EMSCRIPTEN_KEEPALIVE
int physics3d_raycast(float ox, float oy, float oz, float dx, float dy, float dz,
                      uint32_t layerMask) {
    g().queryBuffer.clear();
    if (!g().isValid()) return 0;
    const RRayCast ray{RVec3(ox, oy, oz), Vec3(dx, dy, dz)};
    RayCastResult hit;
    const MaskLayerFilter filter(layerMask);
    if (!g().system->GetNarrowPhaseQuery().CastRay(ray, hit, {}, filter)) return 0;

    const RVec3 point = ray.GetPointOnRay(hit.mFraction);
    const BodyLockRead lock(g().system->GetBodyLockInterface(), hit.mBodyID);
    Vec3 normal = Vec3::sZero();
    if (lock.Succeeded()) {
        normal = lock.GetBody().GetWorldSpaceSurfaceNormal(hit.mSubShapeID2, point);
    }
    auto owner = g().entityOf.find(hit.mBodyID.GetIndexAndSequenceNumber());
    g().queryBuffer = {
        owner == g().entityOf.end() ? 0.0f : static_cast<float>(owner->second),
        hit.mFraction,
        static_cast<float>(point.GetX()), static_cast<float>(point.GetY()),
        static_cast<float>(point.GetZ()),
        normal.GetX(), normal.GetY(), normal.GetZ(),
    };
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int physics3d_raycastAll(float ox, float oy, float oz, float dx, float dy, float dz, uint32_t layerMask, uint32_t maxHits) {
    g().queryBuffer.clear();
    if (!g().isValid() || maxHits == 0) return 0;
    const Vec3 direction(dx, dy, dz);
    if (!(direction.LengthSq() > 0.0f)) return 0;
    const MaskLayerFilter filter(layerMask);
    const RayCastSettings settings;
    // Entry from a forward cast; exit from a backward cast from the end.
    AllHitCollisionCollector<CastRayCollector> forward, backward;
    g().system->GetNarrowPhaseQuery().CastRay(RRayCast{RVec3(ox, oy, oz), direction}, settings, forward, {}, filter);
    g().system->GetNarrowPhaseQuery().CastRay(RRayCast{RVec3(ox, oy, oz) + direction, -direction}, settings, backward, {}, filter);
    struct Crossing { BodyID body; SubShapeID part; float entry; float exit; };
    std::vector<Crossing> crossings;
    for (const RayCastResult& hit : forward.mHits) {
        auto same = std::find_if(crossings.begin(), crossings.end(), [&](const Crossing& c) { return c.body == hit.mBodyID; });
        if (same == crossings.end()) crossings.push_back({hit.mBodyID, hit.mSubShapeID2, hit.mFraction, 1.0f});
        else if (hit.mFraction < same->entry) { same->entry = hit.mFraction; same->part = hit.mSubShapeID2; }
    }
    for (Crossing& c : crossings) {
        float exit = 1.0f;
        for (const RayCastResult& hit : backward.mHits) if (hit.mBodyID == c.body) exit = std::min(exit, 1.0f - hit.mFraction);
        // The line ends inside this body, so it exits at the end.
        c.exit = std::max(exit, c.entry);
    }
    std::sort(crossings.begin(), crossings.end(), [](const Crossing& a, const Crossing& b) { return a.entry < b.entry; });
    if (crossings.size() > maxHits) crossings.resize(maxHits);
    for (const Crossing& c : crossings) {
        const RVec3 point = RVec3(ox, oy, oz) + Vec3(direction * c.entry);
        Vec3 normal = Vec3::sZero();
        const BodyLockRead lock(g().system->GetBodyLockInterface(), c.body);
        if (lock.Succeeded()) normal = lock.GetBody().GetWorldSpaceSurfaceNormal(c.part, point);
        auto owner = g().entityOf.find(c.body.GetIndexAndSequenceNumber());
        g().queryBuffer.insert(g().queryBuffer.end(), {
            owner == g().entityOf.end() ? 0.0f : static_cast<float>(owner->second), c.entry, c.exit,
            static_cast<float>(point.GetX()), static_cast<float>(point.GetY()), static_cast<float>(point.GetZ()),
            normal.GetX(), normal.GetY(), normal.GetZ(),
        });
    }
    return static_cast<int>(crossings.size());
}

/**
 * Characters are not bodies, so each capsule is cast in its own space, as Jolt's CharacterVirtual
 * queries do. A ray starting inside a capsule hits it at 0; a shooter's own character is excluded by layer.
 */
EMSCRIPTEN_KEEPALIVE
int physics3d_raycastWith(float ox, float oy, float oz, float dx, float dy, float dz,
                          uint32_t layerMask, uint32_t flags) {
    const int worldHit = physics3d_raycast(ox, oy, oz, dx, dy, dz, layerMask);
    if ((flags & 1u) == 0 || !g().isValid()) return worldHit;
    float best = worldHit ? g().queryBuffer[1] : 1.0f;
    const RRayCast ray{RVec3(ox, oy, oz), Vec3(dx, dy, dz)};
    uint32_t entity = 0;
    Vec3 normal = Vec3::sZero();
    bool found = false;
    for (const auto& entry : g().characters) {
        const auto layer = g().characterLayers.find(entry.first);
        if (!layerPasses(layerMask, layer == g().characterLayers.end() ? 0u : layer->second)) continue;
        const auto owner = g().entityOf.find(entry.first | CHARACTER_ID_TAG);
        if (owner == g().entityOf.end()) continue;
        const RMat44 com = entry.second->GetCenterOfMassTransform();
        const RayCast local(ray.Transformed(com.InversedRotationTranslation()));
        RayCastResult hit;
        hit.mFraction = best;
        const Shape* shape = entry.second->GetShape();
        if (!shape->CastRay(local, SubShapeIDCreator(), hit) || hit.mFraction >= best) continue;
        best = hit.mFraction;
        entity = owner->second;
        normal = com.Multiply3x3(shape->GetSurfaceNormal(hit.mSubShapeID2, local.GetPointOnRay(best))).NormalizedOr(Vec3::sAxisY());
        found = true;
    }
    if (!found) return worldHit;
    const RVec3 point = ray.GetPointOnRay(best);
    g().queryBuffer = {
        static_cast<float>(entity), best,
        static_cast<float>(point.GetX()), static_cast<float>(point.GetY()), static_cast<float>(point.GetZ()),
        normal.GetX(), normal.GetY(), normal.GetZ(),
    };
    return 1;
}

// Readback

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_transforms() {
    return reinterpret_cast<uintptr_t>(g().transformBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_transformsBytes() {
    return g().transformBuffer.size() * sizeof(float);
}

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_characterHits() {
    return reinterpret_cast<uintptr_t>(g().characterHitBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_characterHitsBytes() {
    return g().characterHitBuffer.size() * sizeof(float);
}

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_contactEnterMasses() {
    return reinterpret_cast<uintptr_t>(g().contactEnterMassBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_contactEnterMassesBytes() {
    return g().contactEnterMassBuffer.size() * sizeof(float);
}

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_contactEnterSpeeds() {
    return reinterpret_cast<uintptr_t>(g().contactEnterSpeedBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_contactEnterSpeedsBytes() {
    return g().contactEnterSpeedBuffer.size() * sizeof(float);
}

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_contactEnters() {
    return reinterpret_cast<uintptr_t>(g().contactEnterBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_contactEntersBytes() {
    return g().contactEnterBuffer.size() * sizeof(float);
}

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_contactExits() {
    return reinterpret_cast<uintptr_t>(g().contactExitBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_contactExitsBytes() {
    return g().contactExitBuffer.size() * sizeof(float);
}

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_sensorEnters() {
    return reinterpret_cast<uintptr_t>(g().sensorEnterBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_sensorEntersBytes() {
    return g().sensorEnterBuffer.size() * sizeof(float);
}

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_sensorExits() {
    return reinterpret_cast<uintptr_t>(g().sensorExitBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_sensorExitsBytes() {
    return g().sensorExitBuffer.size() * sizeof(float);
}

EMSCRIPTEN_KEEPALIVE
uintptr_t physics3d_queryResult() {
    return reinterpret_cast<uintptr_t>(g().queryBuffer.data());
}

EMSCRIPTEN_KEEPALIVE
size_t physics3d_queryResultBytes() {
    return g().queryBuffer.size() * sizeof(float);
}

}  // extern "C"
