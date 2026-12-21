// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "ParticleNoise.hpp"
#include "../core/Types.hpp"
#include "../math/Math.hpp"
#include "../ecs/RegistrySystems.hpp"
#include "../ecs/components/Transform.hpp"
#include "../ecs/components/ParticleEmitter.hpp"
#include "../ecs/components/ParticleForceField.hpp"
#include "../ecs/components/ParticleCollider.hpp"
#include "Particle.hpp"
#include "ParticleBursts.hpp"
#include "ParticleEasing.hpp"
#include "ParticleShapes.hpp"

#include <unordered_map>
#include <unordered_set>
#include <functional>
#include <random>
#include <array>
#include <algorithm>
#include "../core/Reflection.hpp"

namespace esengine { class RandomSource; }

namespace esengine::particle {

// Resolution of the over-life lookup tables TS bakes from a gradient or curve.
ES_CONST(ts=GRADIENT_LUT_SIZE)
inline constexpr int kColorLutSize = 32;
using ColorLut = std::array<glm::vec4, kColorLutSize>;
// A multiplier on the particle's start size.
using SizeLut = std::array<f32, kColorLutSize>;

// Cap on a particle trail's recorded points; the component's trailPoints picks how
// many to keep.
inline constexpr int kMaxTrailPoints = 12;

// Gathered once per update() so the per-particle loop touches no components.
struct ForceFieldInstance {
    i32 type = 0;
    glm::vec3 position{0.0f};
    glm::vec3 direction{1.0f, 0.0f, 0.0f};  // Normalized; Directional only.
    f32 strength = 0.0f;
    f32 radius = 0.0f;                 // 0 = unbounded
    f32 radiusSq = 0.0f;
    bool falloff = true;
};

// A scene ParticleCollider flattened to what a distance function needs, gathered once per update(). The GPU kernel
// reads the same record: three vec4s and four words, so the layout is the same in both languages.
struct SdfColliderInstance {
    glm::vec3 position{0.0f};
    f32 shape = 0.0f;
    glm::quat rotation{1.0f, 0.0f, 0.0f, 0.0f};
    f32 ext[3] = {0.0f, 0.0f, 0.0f};  // sphere: radius. box: half extents. capsule: radius, half height.
    f32 inverted = 0.0f;
    u32 mask = 0xffffu;
    u32 pad[3] = {0, 0, 0};
};
/// How far a world point is outside a collider, negative inside; what the kernel's sdfOne answers.
f32 sdfDistance(const SdfColliderInstance& c, const glm::vec3& point);

// Fixed-width batch records shared by Web and native heaps. Integers keep their
// bits (including generational entity IDs); they are not converted through float.
struct CollisionQuery {
    u32 emitter, slot, mode, mask;
    f32 ox, oy, oz, dx, dy, dz;
};
struct CollisionReply {
    u32 status, body; // 0 miss, 1 hit, 2 backend unavailable
    f32 x, y, z, nx, ny, nz;
};
struct CollisionEvent {
    u32 emitter, slot, body, mode;
    f32 x, y, z, nx, ny, nz, vx, vy, vz;
    u32 publish;
};
struct CollisionStats {
    u32 emitter = 0, queries = 0, hits = 0, budgetSkipped = 0, distanceSkipped = 0;
    u32 unavailable = 0, events = 0, eventDropped = 0, fallbacks = 0, mode = 0;
};
static_assert(sizeof(CollisionQuery) == 40 && sizeof(CollisionReply) == 32);
static_assert(sizeof(CollisionEvent) == 56 && sizeof(CollisionStats) == 40);

/// What one frame asks of a GPU-simulated emitter: how long to advance, how many to spawn and where in the ring they go.
struct GpuStep {
    u64 entitySet = 0;
    Entity emitter = INVALID_ENTITY;
    f32 dt = 0.0f;
    f32 noiseTime = 0.0f;
    u32 capacity = 0;
    u32 firstIndex = 0;   ///< Absolute index of the first particle born this step (slot = index % capacity).
    u32 spawnCount = 0;   ///< Born this step: `smoothCount` spread across dt, then the rest as one burst.
    u32 smoothCount = 0;
    u32 drawCount = 0;    ///< Slots that may hold a live particle once this step has run.
    bool reset = false;   ///< Kill everything first (a reset() since the last step).
    bool fed = false;     ///< A GPU parent's events spawn into it, so any slot may be live whatever was scheduled.
};

struct EmitterState {
    ParticlePool pool;
    f32 emission_accumulator = 0.0f;
    f32 elapsed_time = 0.0f;
    f32 burst_timer = 0.0f;
    /// Where the scheduled bursts last looked: the emitting clock of the previous step, below zero before the first.
    f32 burst_clock = -1.0f;
    // Advances even while stopped, so the turbulence never snaps when emission pauses.
    f32 noise_time = 0.0f;
    bool playing = false;
    bool first_update = true;

    // Sized only once trails are enabled. trail_pos is [capacity x kMaxTrailPoints]
    // particle-space positions by pool index, oldest first; trail_count is how many
    // slots each particle has filled.
    std::vector<glm::vec3> trail_pos;
    std::vector<u8> trail_count;

    u32 collisionCursor = 0, collisionOrdinal = 0;

    // GPU simulation: the emitter keeps its schedule here (rate, bursts, duration) and the particles live in
    // a GPU ring this state only counts. The pool stays empty, so a million-particle emitter costs no heap.
    bool gpu = false;
    u32 gpuCapacity = 0;
    f32 gpuDt = 0.0f;
    u32 gpuSmooth = 0, gpuBurst = 0;
    u32 gpuSpawned = 0;
    // An upper bound in simulation seconds, reduced when a GPU step actually runs.
    f32 gpuAliveFor = 0.0f;
    f32 gpuLifetime = 0.0f;
    bool gpuReset = false;
    bool gpuFed = false;

    explicit EmitterState(u32 capacity) : pool(capacity) {}
};

class ParticleSystem : public ecs::RegistrySystem {
public:
    static constexpr const char* kRandomStream = "particles";

    ParticleSystem();

    /** Re-derive this system's generator from the engine's seed. Spawns after
     *  this point reproduce; particles already alive keep the values they got. */
    void reseedFrom(const esengine::RandomSource& source);

    bool update(ecs::Registry& registry, f32 dt, const std::unordered_set<u32>* screenDomain = nullptr);

    /// Whether emitters that ask for GPU simulation get it. Set by the renderer, which knows the device; false
    /// means they run on the CPU, capped at kGpuFallbackCapacity.
    void setGpuAvailable(bool available) { gpu_available_ = available; }
    bool gpuAvailable() const { return gpu_available_; }
    /// The device runs the GPU kernel as vertex feedback (WebGL2), which cannot fire events, keep trails or read depth:
    /// an emitter that needs one of those, or is another's child, is simulated on the CPU there.
    void setGpuVertexOnly(bool vertexOnly) { gpu_vertex_only_ = vertexOnly; }
    /// Whether @p emitter gets the GPU simulation it may ask for, on this device.
    bool gpuSimulates(Entity entity, const ecs::ParticleEmitter& emitter, bool screenSpace = false) const;
    static constexpr u32 kGpuMaxCapacity = 2'000'000;
    static constexpr u32 kGpuFallbackCapacity = 20'000;

    /// What a GPU emitter has to do to catch up: the time, the births, where in the ring they go. False when the entity
    /// is not simulated on the GPU. Nothing is consumed until commitGpuStep, so a step that was asked for and never run
    /// (a collect whose frame did not reach the graph) is asked for again next time rather than lost.
    bool peekGpuStep(Entity entity, GpuStep& out) const;
    /// The kernel ran this step: the time and births it covered are spent.
    void commitGpuStep(Entity entity, const GpuStep& step);
    const std::vector<ForceFieldInstance>& forceFields() const { return force_fields_; }
    const std::vector<SdfColliderInstance>& sdfColliders() const { return sdf_colliders_; }

    /// Collisions a kernel reported, a frame or two late since they come back from the GPU; they reach the game as any others do.
    void addGpuCollisions(Entity entity, u32 total, const CollisionEvent* events, u32 count);

    // update() integrates; resolveCollisions() completes all queries in this same
    // frame before rendering. No reply survives into the next update.
    const std::vector<CollisionQuery>& collisionQueries() const { return collision_queries_; }
    const std::vector<CollisionEvent>& collisionEvents() const { return collision_events_; }
    const std::vector<CollisionStats>& collisionStats() const { return collision_stats_; }
    void setCollisionBudget(u32 queries, u32 events, bool debug = false) {
        collision_debug_ = debug;
        query_budget_ = std::min(queries, 65536u); event_budget_ = std::min(events, 16384u);
    }
    void resolveCollisions(ecs::Registry& registry, const CollisionReply* replies, u32 count);

    void play(Entity entity);
    void stop(Entity entity);
    void reset(Entity entity);
    void forgetEmitter(Entity entity);

    u32 aliveCount(Entity entity) const;

    /**
     * @brief Spawn @p count of @p entity's particles at a world point now (sparks, a muzzle flash) without moving the
     *        emitter. Its shape stands at @p position with local +Y along @p normal when given (else the entity's turn);
     *        @p velocity is added to each. Local-space emitters keep them in their own frame. CPU emitters only: a GPU
     *        one answers 0.
     * @return How many were spawned (fewer than asked when the pool or the particle budget is full).
     */
    u32 emitAt(ecs::Registry& registry, Entity entity, u32 count, const glm::vec3& position,
               const glm::vec3& normal, const glm::vec3& velocity, bool screenSpace = false);
    u32 totalAliveParticles() const;
    void setParticleLimit(u32 limit) { particle_limit_ = limit; }

    template<typename Fn>
    void forEachParticle(Entity entity, Fn&& fn) const {
        auto it = states_.find(entity);
        if (it != states_.end()) it->second.pool.forEachAlive(fn);
    }

    EmitterState* getState(Entity entity);
    const EmitterState* getState(Entity entity) const;

    /** count == kColorLutSize sets, 0 clears. A set LUT replaces start/end color and easing. */
    void setColorLut(Entity entity, const f32* rgba, i32 count);
    void setSizeLut(Entity entity, const f32* values, i32 count);

    /** Scales how fast a particle travels along its trajectory. It is not a force:
     *  gravity, damping and noise still accumulate into velocity unscaled. */
    void setSpeedLut(Entity entity, const f32* values, i32 count);

    /** `count` pairs of (seconds, particles) in `values`. */
    void setBursts(Entity entity, const f32* values, i32 count);

    /// The over-life curves an entity was given, for the GPU kernel to read; null where none was set.
    const ColorLut* colorLut(Entity entity) const { auto it = colorLuts_.find(entity); return it == colorLuts_.end() ? nullptr : &it->second; }
    const SizeLut* sizeLut(Entity entity) const { auto it = sizeLuts_.find(entity); return it == sizeLuts_.end() ? nullptr : &it->second; }
    const SizeLut* speedLut(Entity entity) const { auto it = speedLuts_.find(entity); return it == speedLuts_.end() ? nullptr : &it->second; }

private:
    void emitParticles(const ecs::ParticleEmitter& emitter,
                       const ecs::Transform& transform,
                       EmitterState& state, u32 count);

    // `velocityBias` is how a sub-emitter burst inherits its parent particle's motion.
    // `allowBirthTrigger` is false for a sub-burst's own spawn, so a drain cannot
    // re-enter the request buffer it is reading.
    void emitInto(const ecs::ParticleEmitter& emitter, EmitterState& state,
                  const EmitterFrame& frame, bool isWorldSpace,
                  glm::vec3 velocityBias, u32 count, bool allowBirthTrigger, u32 depth = 0,
                  const EmitterFrame* storageFrame = nullptr);

    void drainSubEmitters(ecs::Registry& registry, Entity parent, Entity child,
                          f32 inheritVelocity, f32 chance);

    void updateParticles(const ecs::ParticleEmitter& emitter, EmitterState& state, f32 dt,
                         const ColorLut* colorLut, const SizeLut* sizeLut,
                         const SizeLut* speedLut,
                         const EmitterFrame& frame, bool isWorldSpace);
    void collisionStep(const ecs::ParticleEmitter&, EmitterState&, Particle&, glm::vec3 from,
                       const EmitterFrame&, bool world);
    void collide(const ecs::ParticleEmitter&, EmitterState&, Particle&, glm::vec3 point,
                 glm::vec3 normal, u32 body, const EmitterFrame&, bool world);
    void floorCollision(const ecs::ParticleEmitter&, EmitterState&, Particle&, const EmitterFrame&, bool world);
    void sdfCollision(const ecs::ParticleEmitter&, EmitterState&, Particle&, const EmitterFrame&, bool world);
    f32 randomRange(f32 min, f32 max);
    u32 collisionQuota(Entity emitter) const;



    // Queued during a parent's update and drained into its child right after.
    struct SubEmitRequest { glm::vec3 position; glm::vec3 velocity; u32 depth = 0; };
    std::vector<SubEmitRequest> subemit_requests_;

    struct PendingCollision { Entity emitter; u32 generation; EmitterFrame frame; bool world; std::size_t stats; };
    std::vector<CollisionQuery> collision_queries_;
    std::vector<PendingCollision> collision_pending_;
    std::vector<CollisionEvent> collision_events_;
    std::vector<CollisionStats> collision_stats_;
    std::vector<glm::vec3> collision_cameras_;
    Entity collision_emitter_{};
    std::size_t collision_stats_index_ = 0;
    u32 query_budget_ = 4096, event_budget_ = 1024, event_attempts_ = 0;
    u32 collision_child_bursts_ = 0;
    u32 collision_frame_ = 0;
    bool collision_debug_ = false;
    std::unordered_map<Entity, u32> collision_quotas_;
    std::vector<Entity> scene_emitters_;
    std::vector<SubEmitRequest> drain_scratch_;
    std::unordered_map<Entity, EmitterState> states_;
    // A play() before the emitter's state exists is applied when it is created.
    std::unordered_set<Entity> pending_play_;
    std::unordered_map<Entity, ColorLut> colorLuts_;
    std::unordered_map<Entity, SizeLut> sizeLuts_;
    std::unordered_map<Entity, SizeLut> speedLuts_;
    std::unordered_map<Entity, std::vector<ScheduledBurst>> burstSchedules_;
    std::mt19937 rng_;
    bool gpu_available_ = false;
    bool gpu_vertex_only_ = false;
    /// The emitters some enabled emitter names as its child, as of the last update.
    std::unordered_set<u32> gpu_children_;
    u32 particle_limit_ = 0xffffffffu;
    std::vector<u32> dead_particle_indices_;
    noise::GradientCache noise_gradients_;
    // Rebuilt each update(); applied to world-space particles only.
    std::vector<ForceFieldInstance> force_fields_;
    std::vector<SdfColliderInstance> sdf_colliders_;
    struct GpuCollisions { Entity entity; u32 total; std::vector<CollisionEvent> events; };
    std::vector<GpuCollisions> gpu_collisions_;
    void onEntityDestroyed(Entity entity) override;
    void onRegistryCleared() override;
    void clearCollisionFrame();
};

}  // namespace esengine::particle
