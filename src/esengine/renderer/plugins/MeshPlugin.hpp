// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include <array>
#include "../store/MaterialStore.hpp"
#include "../RenderTypePlugin.hpp"
#include "../draw/BatchVertex.hpp"
#include "../draw/MeshGeometry.hpp"
#include "../../resource/Handle.hpp"
#include "../lod/ClusterSelection.hpp"

#include <glm/glm.hpp>
#include <glm/gtc/quaternion.hpp>

#include <memory>
#include <unordered_map>
#include <vector>

namespace esengine {

class Mesh;
struct MaterialRecord;
class MaterialStore;
namespace ecs {
struct MeshInstances;
struct MeshRenderer;
struct Transform;
}  // namespace ecs

/// What a draw asks of the engine's mesh program past its variant, as MeshSceneLighting does of a material's.
struct MeshDrawAsk {
    SceneFogDraw fog = SceneFogDraw::Distance;
    FogCovers fogCovers = FogCovers::Surface;
    bool directLight = true;
    bool simpleBaked = false;
};

/** @brief MeshRenderer geometry streamed through the Batch face, sorting and lighting like sprites. */
class MeshPlugin : public RenderTypePlugin {
public:
    void init(RenderFrameContext& ctx) override;
    u32 logarithmicDepthProgram(RenderFrameContext& ctx, u32 program) override;
    /// Resident geometry is the only thing the engine draws depth-only. A flat
    /// renderable's shadow is ShadowCaster2D's to cast, not the map's.
    bool castsShadows() const override { return true; }
    bool drawsMotion() const override { return true; }
    bool castInputs(RenderFrameContext& ctx, ecs::Registry& registry, u64& key) override;
    bool castHeldInputs(u64& key) const override;
    u32 castMoverCount() const override { return static_cast<u32>(movers_.size()); }
    bool cachedPlacementBounds(const ecs::Registry& registry, Entity entity,
                               const PlacementMeshes& meshes, f32 bend, glm::vec3& lo, glm::vec3& hi) const override;
    void collect(RenderCollectContext& ctx) override;
    void collectCausticReceivers(RenderCollectContext& fixed, RenderCollectContext& moving) override;
    RenderPrewarmResult prewarm(RenderFrameContext& ctx, ecs::Registry& registry,
                                const Entity* entities, u32 count, bool shadowPasses) override;
    /** @brief Ready programs from facts already gathered — the door a PREPARED
     *         cell comes through, before any entity of it exists. */
    RenderPrewarmResult prewarmFacts(RenderFrameContext& ctx, const MeshProgramFacts* facts,
                                     u32 count, bool shadowPasses, bool residentGeometry);
    RenderPrewarmResult prewarmDocument(RenderFrameContext& ctx, const MeshDocumentRecord* rows,
                                        u32 count, bool shadowPasses) override;
    const char* collectScope() const override { return "render.collect.mesh"; }
    bool drawsAtFullResolution() const override { return true; }
    bool clusterInspect(u32 entityId, u32& triangles, u32& clusters) const override;

private:
    void collectMeshes(RenderCollectContext& primary, RenderCollectContext* movingReceivers);

    /** Shader variants compiled during the current collect — see meshProgram. */
    u32 compiled_this_frame_ = 0;
    /** The last one built, so a late compile can be named rather than counted. */
    u32 last_compiled_variant_ = 0;
    std::vector<BatchVertex> scratch_;  ///< Reused per mesh; amortizes the transform buffer.
    /// Resident-geometry programs, indexed by {has normals, lit, normal-mapped,
    /// skinned, depth-only, environment-mapped, lightmapped}: what the geometry
    /// carries and what the draw asked for are separate. Compiled on first use.
    std::array<u32, MESH_VARIANTS> mesh_programs_{};
    std::array<bool, MESH_VARIANTS> mesh_compiled_{};
    /// The shader RESOURCES behind those ids, kept because init() runs again
    /// after a device rebuild: with no handle to release, each rebuild left a
    /// dead shader in the pool and one more program the host never freed.
    std::array<resource::ShaderHandle, MESH_VARIANTS> mesh_shaders_{};
    std::unordered_map<u32, u32> variant_by_program_;
    std::unordered_map<u32, resource::ShaderHandle> logarithmic_shaders_;
    /// The variants a MeshDrawAsk changed, by both: few scenes have one, so not in the arrays.
    std::unordered_map<u64, resource::ShaderHandle> asked_shaders_;
    /// One entity's bone matrices while they are being built; reused per draw.
    std::vector<glm::mat4> pose_scratch_;
    u32 meshProgram(RenderFrameContext& ctx, u32 variant, bool logarithmic = false, const MeshDrawAsk& ask = {});
    /**
     * The program a mesh draws with while its own is still compiling in the background: the mesh shader unlit, so the
     * texture, the vertex colour and the bake and nothing else, for the same vertex source and the same outputs. Small, and
     * compiled in place the first time it is asked for, so it is ready the frame a scene first draws: what an engine shows
     * as its default material until a shader is ready. 0 where it could not be built.
     */
    u32 previewProgram(RenderFrameContext& ctx, u32 variant);
    void scheduleSkins(RenderFrameContext& ctx, ecs::Registry& registry, SkinCache& cache) override;

    /// Where one mesh stood the last two times a view drew it: the motion between them is what a temporal
    /// effect follows. Per view and entity, kept only while a temporal effect asks for it.
    struct Pose {
        glm::mat4 previous{1.0f};
        glm::mat4 current{1.0f};
        /// A skinned mesh's bones are world-space and the entity's own transform says nothing about it, so what
        /// moved is the palette: the one it was drawn with last time and the one it is drawn with now.
        std::vector<glm::mat4> bonesPrevious;
        std::vector<glm::mat4> bonesCurrent;
        u64 frame = 0;
        /// The render origin `current` was placed from.
        glm::dvec3 origin{0.0};
    };
    std::unordered_map<u64, Pose> poses_;
    void trackPose(Pose& pose, const RenderFrameContext& ctx, const glm::mat4& model,
                   const std::vector<glm::mat4>* bones = nullptr);
    static u64 poseKey(const RenderFrameContext& ctx, Entity entity) {
        return ctx.motion_key * 0x9E3779B97F4A7C15ull ^ static_cast<u64>(entity.id());
    }
    /**
     * @brief Per-entity draw derivation that views do not change, rebuilt on Transform, MeshRenderer, mesh, material,
     * component or origin changes.
     */
    struct PlacedInstance {
        glm::vec3 at{0.0f};
        glm::vec3 centre{0.0f};
        glm::vec3 half{0.0f};
        f32 radius = 0.0f;
        f32 grow = 0.0f;
    };
    struct MeshProxy {
        struct PlacementSelection {
            struct Inputs {
                u64 recordVersion = 0;
                Frustum frustum{};
                glm::vec3 eye{0.0f};
                f32 drawDistance = 0.0f;
                f32 minDistance = 0.0f;
                f32 shadowDistance = 0.0f;
                f32 lodDistance = 0.0f;
                f32 lod2Distance = 0.0f;
                u8 distanceRange = 0;
                bool eyeKnown = false;
                bool measuring = false;
                bool operator==(const Inputs&) const = default;
            };
            Inputs inputs;
            std::array<std::vector<u32>, 3> lists;
            std::array<f32, 3> reach{};
            u32 tooFar = 0;
            u32 outside = 0;
        };
        Entity entity = INVALID_ENTITY;
        /// The last registry tick at which the proxy was derived or checked against its inputs.
        u32 readAt = 0;
        /// When `present` was last confirmed against the components that rule keeping out.
        u32 presentAt = 0;
        u32 epoch = 0;
        /// Which of those components the entity has, one bit each (see ruledOut in MeshPlugin.cpp).
        u8 present = 0;
        /// Whether the draw is derived from what is kept; false, it is derived every walk.
        bool kept = false;
        bool depthTested = false;
        f32 bend = 0.0f;
        u64 meshStore = 0;
        u64 meshRevision = 0;
        u64 materialStore = 0;
        u64 materialRevision = 0;
        const Mesh* resident = nullptr;
        const MaterialRecord* material = nullptr;
        glm::vec3 position{0.0f};
        glm::quat rotation{1.0f, 0.0f, 0.0f, 0.0f};
        glm::vec3 scale{1.0f};
        glm::vec3 boxCentre{0.0f};
        glm::vec3 boxHalf{0.0f};
        /// Three RGBA texels each, ready to copy to a rigid instance. The omitted affine
        /// row is restored only for consumers that need the full matrix, such as motion.
        glm::mat3x4 modelRows{1.0f};
        glm::mat3x4 normalRows{0.0f};
        glm::mat4 model() const { return glm::transpose(glm::mat4(modelRows)); }
        /// normalTextureId is left 0: a texture's id is asked every walk.
        MeshProgramFacts facts;
        /// The entity's pose for the view that last asked (poseKey), while poses_ has erased nothing since (pose_generation_):
        /// a pointer into an unordered_map stays good until its node is erased.
        Pose* pose = nullptr;
        u64 poseKey = 0;
        u32 poseGeneration = 0;
        // Keep group-only data out of the array traversed for every rigid mesh.
        struct Placements {
            bool placementBoundsValid = false;
            PlacementMeshes meshes;
            std::array<u64, 2> standInRevisions{};
            glm::vec3 placementMin{0.0f};
            glm::vec3 placementMax{0.0f};
            f32 placementGrow = 0.0f;
            /// How far from its own origin any instance reaches.
            f32 placementReach = 0.0f;
            /// The nearest instance to an eye, kept while the eye has moved too little to change it by much (nearestPlacement).
            struct Nearest {
                u64 recordVersion = 0;
                glm::vec3 eye{0.0f};
                f32 gap = 0.0f;
            };
            Nearest nearest;
            /// Names these placements for as long as they stand, whatever becomes of their records (PlacementCullSet::key).
            u64 key = 0;
            std::vector<PlacedInstance> instances;
            std::vector<u8> records;
            u64 recordVersion = 0;
            /// Only allocated for large groups that need individual selection in a scene view.
            std::unique_ptr<PlacementSelection> selection;
            std::unique_ptr<PlacementSelection> causticSelection;
        };
        std::unique_ptr<Placements> placements;
        u64 causticCullView = 0;
        bool causticVisible = false;
    };
    /**
     * @brief The clusters one entity's clustered mesh is drawn through: the index buffer holding them and what it was picked for.
     *
     * @details Picked from the SCENE camera's eye for every pass of the frame, a shadow map's included, so a surface and its
     *          shadow are the same triangles. The buffer is rewritten only when the picked clusters change: an eye that stands
     *          still, or moves without crossing a cluster's threshold, costs the pick and nothing else.
     */
    struct ClusterCut {
        BufferHandle buffer = BufferHandle::Invalid;
        /// Indices the buffer has room for, and how many of them are the cut.
        u32 capacity = 0;
        u32 indexCount = 0;
        u32 clusters = 0;
        u64 signature = 0;
        const Mesh* mesh = nullptr;
        u64 meshRevision = 0;
        /// What the buffer's indices were written on: a rebuilt device left the storage empty.
        Stamp written;
        lod::ClusterEye eye;
        /// The clusters the buffer holds, in the order it holds them: what the cluster view colours one by one.
        std::vector<u32> ids;
        bool picked = false;
        /// The collect that last drew through it (cluster_serial_): one not drawn for a while gives its buffer back.
        u64 usedAt = 0;
    };
    std::unordered_map<u32, ClusterCut> cluster_cuts_;
    std::vector<u32> cluster_picked_, cluster_indices_;
    u64 cluster_serial_ = 0;
    /// The scene view's measure of a world unit at one unit from its eye, in pixels, and whether it is orthographic: read off
    /// the last scene collect, and what every other pass of the frame picks by.
    f32 cluster_scale_ = 0.0f;
    bool cluster_flat_ = false;
    u32 cluster_meshes_ = 0, cluster_triangles_ = 0, cluster_source_triangles_ = 0, cluster_rebuilt_ = 0, cluster_drawn_ = 0;
    /// Draws this collect gave the preview program because their own was still compiling.
    u32 waiting_materials_ = 0;
    /// Set while previewProgram builds a variant: its link is not deferred, whatever the device does for others.
    bool compile_in_place_ = false;
    /**
     * @brief The cut @p entity draws @p mesh through this frame, or null where it is drawn whole (the device refused a buffer).
     */
    const ClusterCut* clusterCut(RenderCollectContext& collect, Entity entity, const Mesh& mesh, const glm::vec3& position,
                                 const glm::quat& rotation, const glm::vec3& scale);

    /// Moves whenever poses_ erases a node, so a pose a proxy points at is known to be still there.
    u32 pose_generation_ = 0;
    /** @brief The pose @p entity has in this view, made if @p make; through @p kept's pointer when that is still good. */
    Pose* poseOf(const RenderFrameContext& ctx, Entity entity, MeshProxy* kept, bool make);
    /// Indexed by entity index: where in proxies_ that entity's proxy is, or ~0u.
    std::vector<u32> proxy_slot_;
    std::vector<MeshProxy> proxies_;
    /// Moves when something every proxy was derived from changes: the render origin, the material store object, or the registry
    /// walked (Registry::identity: its ticks and entities are its own, and a scene loaded again is another registry).
    u32 proxy_epoch_ = 1;
    u64 proxy_registry_ = 0;
    glm::dvec3 proxy_origin_{0.0};
    const MaterialStore* proxy_materials_ = nullptr;
    /// Proxies kept and rebuilt this walk, and (with the change audit on) kept ones found to differ from a fresh derivation.
    u32 proxies_kept_ = 0, proxies_built_ = 0;
    u32 proxies_stale_total_ = 0;
    bool warned_stale_ = false;
    struct ProxyRead {
        u32 now = 0;
        u32 meshChangedAt = 0;
        u32 placementsChangedAt = 0;
        u32 transformChangedAt = 0;
        u32 rulesChangedAt = 0;
    };
    /**
     * @brief The proxy for @p entity, rebuilt if anything it was derived from changed since.
     * @return Null when the entity's draw is not one that is kept; it is then derived as it always was.
     */
    MeshProxy* retain(RenderCollectContext& collect, Entity entity, const ecs::MeshRenderer& mesh,
                            ecs::Transform& transform, const ProxyRead& read);
    void deriveProxy(RenderCollectContext& collect, MeshProxy& proxy, Entity entity, const ecs::MeshRenderer& mesh,
                     ecs::Transform& transform, u8 present, u32 now);
    static void resetPlacementBounds(MeshProxy& proxy, const ecs::MeshInstances& set,
                                     glm::vec3& localCentre, glm::vec3& localHalf);
    static void includePlacementBounds(MeshProxy& proxy, const PlacedInstance& instance);
    static bool translatePlacements(MeshProxy& proxy, const ecs::MeshInstances& set, ecs::Transform& transform, u32 now);
    /// castInputs: the registry and tick it last looked at, and a count it moves whenever what a caster is changed since.
    u64 cast_registry_ = 0;
    u32 cast_tick_ = 0;
    u32 cast_activity_ = 0;
    u64 cast_serial_ = 0;
    u64 cast_held_serial_ = 0;
    u64 cast_held_key_ = 0;
    bool cast_held_vouched_ = false;
    u32 cast_look_ = 0;
    /// Materials of meshes that can enter the regular shadow pass, including offscreen and not-yet-resident meshes.
    std::vector<u32> cast_materials_;
    std::vector<u64> cast_changed_at_;
    std::vector<u32> mover_at_;
    std::vector<Entity> movers_;
    // This subset follows the active mesh view's order, including when a draw's sort key ties.
    struct MoverViewStamp {
        u64 registry = 0;
        u32 activity = 0;
        u32 hierarchy = 0;
        u32 transformsVersion = 0;
        u32 meshesVersion = 0;
        usize transforms = 0;
        usize meshes = 0;
        bool operator==(const MoverViewStamp&) const = default;
    };
    MoverViewStamp mover_view_stamp_;
    std::vector<Entity> active_movers_;
    bool mover_view_dirty_ = true;
    Frustum caustic_frustum_;
    u64 caustic_cull_view_ = 0;
    bool isMover(Entity entity) const {
        const u32 index = entity.index();
        return index < mover_at_.size() && mover_at_[index] != 0 && movers_[mover_at_[index] - 1] == entity;
    }
    void addMover(Entity entity);
    bool dropStillMovers();
    void clearMovers();
    /// Programs this plugin has built: a caster asked for one not built before is drawn by another program than last time.
    u32 programs_built_ = 0;
    bool warned_material_ = false;  ///< A material on resident geometry is said once.
    bool warned_bones_ = false;     ///< A skin over the pose budget is said once.
    bool warned_lod_ = false;       ///< A group that cannot be honoured is said once.
};

}  // namespace esengine
