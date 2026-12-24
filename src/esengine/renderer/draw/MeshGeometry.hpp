// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    MeshGeometry.hpp
 * @brief   Shared mesh LOD eligibility and local bounds for drawing and shadow fitting.
 */
#pragma once

#include "PlacementBounds.hpp"
#include "../lod/LodSelection.hpp"
#include "../../ecs/components/LODGroup.hpp"
#include "../../ecs/components/MeshRenderer.hpp"
#include "../../ecs/components/PathRiders.hpp"
#include "../../resource/Mesh.hpp"
#include "../../resource/ResourceManager.hpp"
#include <algorithm>

namespace esengine {

/** The model a rigid mesh is drawn by, and what its placements are placed from. */
inline glm::mat4 meshPlacementParent(const glm::vec3& position, const glm::quat& rotation, const glm::vec3& scale) {
    return glm::translate(glm::mat4(1.0f), position) * glm::mat4_cast(rotation) * glm::scale(glm::mat4(1.0f), scale);
}

/** Bounds include every usable level so selecting a different level cannot change the selection metric. */
struct LodLevels {
    const Mesh* mesh[lod::kMaxStandIns + 1]{};
    lod::LevelSet set;
    glm::vec3 localMin{0.0f};
    glm::vec3 localMax{0.0f};
    bool gap = false;
    bool disordered = false;
    bool skinMismatch = false;
};

/** False when neither a usable stand-in nor a valid cull size can replace the base mesh. */
inline bool gatherLodLevels(resource::ResourceManager& resources, const ecs::LODGroup& group,
                            const Mesh& base, LodLevels& out) {
    out = LodLevels{};
    out.mesh[0] = &base;
    out.localMin = base.localMin;
    out.localMax = base.localMax;
    out.set.cull = group.cullSize;
    out.set.hysteresis = group.hysteresis;

    const resource::MeshHandle handles[lod::kMaxStandIns] = {group.lod1, group.lod2, group.lod3};
    const f32 sizes[lod::kMaxStandIns] = {group.lod1Size, group.lod2Size, group.lod3Size};
    for (u8 i = 0; i < lod::kMaxStandIns; ++i) {
        const Mesh* standIn = handles[i].isValid() ? resources.getMesh(handles[i]) : nullptr;
        if (!standIn || !standIn->isDrawable()) {
            // A missing level ends the reachable prefix, even if later slots are populated.
            for (u8 j = static_cast<u8>(i + 1); j < lod::kMaxStandIns; ++j) {
                if (handles[j].isValid()) out.gap = true;
            }
            break;
        }
        if (base.isSkinned() && standIn->inverseBind.size() != base.inverseBind.size()) {
            out.skinMismatch = true;
            break;
        }
        if (i > 0 && sizes[i] >= sizes[i - 1]) out.disordered = true;
        out.mesh[i + 1] = standIn;
        out.set.takeOver[i] = sizes[i];
        out.set.count = static_cast<u8>(i + 1);
        out.localMin = glm::min(out.localMin, standIn->localMin);
        out.localMax = glm::max(out.localMax, standIn->localMax);
    }
    // A cull size alone cannot validate a group whose first stand-in has an incompatible skeleton.
    return out.set.count > 0 || (out.set.cull > 0.0f && !out.skinMismatch);
}

/** Placement geometry uses one model matrix and draw layout at every distance. */
struct PlacementMeshes {
    const Mesh* levels[3]{};

    bool operator==(const PlacementMeshes&) const = default;

    u32 levelAt(f32 distance, f32 lod1Distance, f32 lod2Distance) const {
        if (levels[2] && distance > lod2Distance) return 2;
        if (levels[1] && distance > lod1Distance) return 1;
        return 0;
    }
};

inline PlacementMeshes placementMeshes(resource::ResourceManager& resources, const Mesh& base,
                                       const ecs::MeshInstances& placements) {
    const auto standIn = [&](resource::MeshHandle handle) -> const Mesh* {
        const Mesh* mesh = handle.isValid() ? resources.getMesh(handle) : nullptr;
        return mesh && mesh->isDrawable() && mesh->hasNormals == base.hasNormals
            && mesh->hasTangents == base.hasTangents && mesh->hasLightmapUV == base.hasLightmapUV
            && mesh->hasUv1 == base.hasUv1 ? mesh : nullptr;
    };
    return {{&base, standIn(placements.lod1Mesh),
        placements.lod2Distance > 0.0f ? standIn(placements.lod2Mesh) : nullptr}};
}

/** Include every usable LOD and any local vertex displacement before transforming placements. */
inline void meshLocalBounds(const PlacementMeshes& meshes, f32 displacement, glm::vec3& lo, glm::vec3& hi) {
    lo = meshes.levels[0]->localMin;
    hi = meshes.levels[0]->localMax;
    for (u32 i = 1; i < 3; ++i) {
        if (const Mesh* mesh = meshes.levels[i]) {
            lo = glm::min(lo, mesh->localMin);
            hi = glm::max(hi, mesh->localMax);
        }
    }
    const glm::vec3 padding(std::max(displacement, 0.0f));
    lo -= padding;
    hi += padding;
}

/// Grow the placement origins by the maximum reach of the mesh at any instance scale or rotation.
inline void meshPlacementLocalBounds(const ecs::MeshInstances& placements, glm::vec3& lo, glm::vec3& hi) {
    const glm::vec3 reach(placement_bounds::radius(lo, hi, 0.0f) * placements.maxScale);
    lo = placements.originMin - reach;
    hi = placements.originMax + reach;
}

/// How far from its place on the path an item's mesh reaches, whichever way the path turns it there.
inline f32 riderReach(const ecs::PathRiders& riders, const glm::vec3& lo, const glm::vec3& hi) {
    const glm::mat3 linear(riders.local);
    const f32 longest = std::max({glm::length(linear[0]), glm::length(linear[1]), glm::length(linear[2])});
    return glm::length(glm::vec3(riders.local[3])) + placement_bounds::radius(lo, hi, 0.0f) * longest;
}

/// The meshes of a set of path traffic: a MeshInstances beside it names the coarser ones.
inline PlacementMeshes riderMeshes(resource::ResourceManager& resources, const Mesh& base, const ecs::MeshInstances* levels) {
    return levels ? placementMeshes(resources, base, *levels) : PlacementMeshes{{&base}};
}

}  // namespace esengine
