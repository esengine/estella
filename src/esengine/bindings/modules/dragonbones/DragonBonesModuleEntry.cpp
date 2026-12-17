// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    DragonBonesModuleEntry.cpp
 * @brief   The DragonBones side module's exported ABI.
 *
 * Handles, batching, returned strings and events come from SkeletalModule.hpp,
 * shared with Spine. Unlike Spine, one file holds several armatures, blending is a
 * fade-in at play rather than a mix table, and the atlas is a single page.
 */
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

#include <algorithm>
#include <cstring>
#include <string>
#include <vector>

#include "./DragonBonesAdapter.hpp"
#include "./DragonBonesBindings.hpp"
#include "../spine/SkeletalModule.hpp"

namespace {

using dragonBones::Armature;
using dragonBones::DragonBonesData;
using dragonBones::EsArmatureProxy;
using dragonBones::EsFactory;
using dragonBones::EsSlot;
using dragonBones::EsTextureAtlasData;

/// A parsed file and its atlas load and unload together.
struct LoadedSkeleton {
    DragonBonesData* data = nullptr;
    EsTextureAtlasData* atlas = nullptr;
    std::string name;
};

struct LiveInstance {
    Armature* armature = nullptr;
    int skeletonHandle = -1;
    float tint[4] = {1.0f, 1.0f, 1.0f, 1.0f};
};

struct Context {
    es::skeletal::HandleTable<LoadedSkeleton> skeletons;
    es::skeletal::HandleTable<LiveInstance> instances;

    es::skeletal::BatchList batches;
    es::skeletal::StringBuffer strings;
    es::skeletal::EventBuffer events;

    std::string lastError;

    Armature* armatureOf(int id) {
        auto* live = instances.find(id);
        return live ? live->armature : nullptr;
    }
};

Context g_ctx;

/// The factory keys its cache by name, so each loaded file needs a unique one.
std::string skeletonName(int handle) { return "es_db_" + std::to_string(handle); }

/// Slots come back in z-order after an advanceTime, so walk order is painter order.
void extractBatches(int instanceId) {
    g_ctx.batches.reset();
    auto* live = g_ctx.instances.find(instanceId);
    if (!live || !live->armature) return;

    es::skeletal::BatchCollector collector(g_ctx.batches);
    for (auto* slot : live->armature->getSlots()) {
        static_cast<EsSlot*>(slot)->emit(collector, live->tint);
    }
}

}  // namespace

extern "C" {

// =============================================================================
// Resources
// =============================================================================

EMSCRIPTEN_KEEPALIVE
int db_loadSkeleton(uintptr_t skeletonPtr, int skeletonLen, uintptr_t atlasPtr, int atlasLen) {
    g_ctx.lastError.clear();
    if (skeletonPtr == 0 || skeletonLen <= 0 || atlasPtr == 0 || atlasLen <= 0) {
        g_ctx.lastError = "empty skeleton or atlas data";
        return -1;
    }

    // Copied rather than cast: the parsers want a C string and the caller's buffer
    // carries no terminator.
    const std::string skeletonText(reinterpret_cast<const char*>(skeletonPtr),
                                   static_cast<std::size_t>(skeletonLen));
    const std::string atlasText(reinterpret_cast<const char*>(atlasPtr), static_cast<std::size_t>(atlasLen));

    const int handle = g_ctx.skeletons.add(LoadedSkeleton{});
    auto* held = g_ctx.skeletons.find(handle);
    held->name = skeletonName(handle);

    auto& factory = EsFactory::instance();
    held->data = factory.parseDragonBonesData(skeletonText.c_str(), held->name, 1.0f);
    if (held->data == nullptr) {
        g_ctx.lastError = "skeleton data could not be parsed";
        g_ctx.skeletons.erase(handle);
        return -1;
    }

    held->atlas = static_cast<EsTextureAtlasData*>(
        factory.parseTextureAtlasData(atlasText.c_str(), nullptr, held->name, 1.0f));
    if (held->atlas == nullptr) {
        g_ctx.lastError = "texture atlas data could not be parsed";
        factory.removeDragonBonesData(held->name);
        g_ctx.skeletons.erase(handle);
        return -1;
    }
    return handle;
}

EMSCRIPTEN_KEEPALIVE
const char* db_getLastError() { return g_ctx.strings.publish(g_ctx.lastError.c_str()); }

EMSCRIPTEN_KEEPALIVE
void db_unloadSkeleton(int handle) {
    auto* held = g_ctx.skeletons.find(handle);
    if (!held) return;

    // Instances hold this data; they go first, or their next update reads freed memory.
    g_ctx.instances.eraseIf([handle](LiveInstance& live) {
        if (live.skeletonHandle != handle) return false;
        if (live.armature) live.armature->dispose();
        return true;
    });

    auto& factory = EsFactory::instance();
    factory.removeTextureAtlasData(held->name);
    factory.removeDragonBonesData(held->name);
    g_ctx.skeletons.erase(handle);
}

EMSCRIPTEN_KEEPALIVE
const char* db_getArmatures(int handle) {
    auto* held = g_ctx.skeletons.find(handle);
    if (!held || !held->data) return g_ctx.strings.publish("[]");
    const auto& names = held->data->armatureNames;
    return g_ctx.strings.publishArray(static_cast<int>(names.size()),
                                      [&names](int i) { return names[static_cast<std::size_t>(i)].c_str(); });
}

EMSCRIPTEN_KEEPALIVE
const char* db_getAtlasImageName(int handle) {
    auto* held = g_ctx.skeletons.find(handle);
    return g_ctx.strings.publish(held && held->atlas ? held->atlas->imagePath.c_str() : "");
}

EMSCRIPTEN_KEEPALIVE
void db_setAtlasTexture(int handle, uint32_t textureId) {
    auto* held = g_ctx.skeletons.find(handle);
    if (!held || !held->atlas) return;
    held->atlas->setTexture(textureId);

    // DragonBones does not watch texture binding, so an instance created before the
    // upload finished (the normal order) would otherwise stay empty forever.
    g_ctx.instances.eraseIf([handle](LiveInstance& live) {
        if (live.skeletonHandle == handle && live.armature) live.armature->invalidUpdate("", true);
        return false;
    });
}

// =============================================================================
// Instances
// =============================================================================

EMSCRIPTEN_KEEPALIVE
int db_createInstance(int skeletonHandle, const char* armatureName) {
    auto* held = g_ctx.skeletons.find(skeletonHandle);
    if (!held) {
        g_ctx.lastError = "no such skeleton";
        return -1;
    }
    auto* armature = EsFactory::instance().buildArmature(armatureName ? armatureName : "", held->name);
    if (armature == nullptr) {
        g_ctx.lastError = "no such armature in this skeleton";
        return -1;
    }
    return g_ctx.instances.add(LiveInstance{armature, skeletonHandle});
}

EMSCRIPTEN_KEEPALIVE
void db_destroyInstance(int instanceId) {
    auto* live = g_ctx.instances.find(instanceId);
    if (!live) return;
    if (live->armature) live->armature->dispose();
    g_ctx.instances.erase(instanceId);
}

// =============================================================================
// Animation
// =============================================================================

EMSCRIPTEN_KEEPALIVE
int db_playAnimation(int instanceId, const char* name, int playTimes) {
    auto* armature = g_ctx.armatureOf(instanceId);
    if (!armature) return 0;
    return armature->getAnimation()->play(name ? name : "", playTimes) != nullptr ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
int db_fadeInAnimation(int instanceId, const char* name, float fadeSeconds, int playTimes) {
    auto* armature = g_ctx.armatureOf(instanceId);
    if (!armature) return 0;
    return armature->getAnimation()->fadeIn(name ? name : "", fadeSeconds, playTimes) != nullptr ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
void db_stopAnimation(int instanceId, const char* name) {
    auto* armature = g_ctx.armatureOf(instanceId);
    if (armature) armature->getAnimation()->stop(name ? name : "");
}

EMSCRIPTEN_KEEPALIVE
void db_setTimeScale(int instanceId, float scale) {
    auto* armature = g_ctx.armatureOf(instanceId);
    if (armature) armature->getAnimation()->timeScale = scale;
}

EMSCRIPTEN_KEEPALIVE
void db_setColor(int instanceId, float r, float g, float b, float a) {
    auto* live = g_ctx.instances.find(instanceId);
    if (!live) return;
    live->tint[0] = r;
    live->tint[1] = g;
    live->tint[2] = b;
    live->tint[3] = a;
}

EMSCRIPTEN_KEEPALIVE
void db_update(int instanceId, float dt) {
    auto* armature = g_ctx.armatureOf(instanceId);
    if (!armature) return;
    g_ctx.events.clear();
    // Return what the last advance retired before this one retires more; nothing
    // else empties that buffer.
    EsFactory::instance().advanceTime(dt);
    armature->advanceTime(dt);
}

EMSCRIPTEN_KEEPALIVE
const char* db_getAnimations(int instanceId) {
    auto* armature = g_ctx.armatureOf(instanceId);
    if (!armature) return g_ctx.strings.publish("[]");
    const auto& names = armature->getAnimation()->getAnimationNames();
    return g_ctx.strings.publishArray(static_cast<int>(names.size()),
                                      [&names](int i) { return names[static_cast<std::size_t>(i)].c_str(); });
}

EMSCRIPTEN_KEEPALIVE
const char* db_getBones(int instanceId) {
    auto* armature = g_ctx.armatureOf(instanceId);
    if (!armature) return g_ctx.strings.publish("[]");
    const auto& bones = armature->getBones();
    return g_ctx.strings.publishArray(static_cast<int>(bones.size()),
                                      [&bones](int i) { return bones[static_cast<std::size_t>(i)]->getName().c_str(); });
}

// Flipped to y-up like the geometry EsSlot::emit hands out, so the drawn skeleton
// lands on the artwork.
EMSCRIPTEN_KEEPALIVE
int db_getBonePoses(int instanceId, uintptr_t outPtr, int capacity) {
    auto* armature = g_ctx.armatureOf(instanceId);
    if (!armature) return 0;
    const auto& bones = armature->getBones();
    float* out = reinterpret_cast<float*>(outPtr);
    const int n = std::min(static_cast<int>(bones.size()), capacity);
    for (int i = 0; i < n; ++i) {
        dragonBones::Bone* bone = bones[static_cast<std::size_t>(i)];
        bone->updateGlobalTransform();
        int parent = -1;
        if (const dragonBones::Bone* p = bone->getParent()) {
            for (int j = 0; j < i; ++j) {
                if (bones[static_cast<std::size_t>(j)] == p) { parent = j; break; }
            }
        }
        constexpr float kRadToDeg = 57.29577951308232f;
        float* at = out + i * 5;
        at[0] = static_cast<float>(parent);
        at[1] = bone->global.x;
        at[2] = -bone->global.y;
        at[3] = -bone->global.rotation * kRadToDeg;
        at[4] = bone->getBoneData()->length;
    }
    return n;
}

// =============================================================================
// Geometry readback
// =============================================================================

// Extract here, not in update: one batch list serves every instance, and the
// getters below must answer for the instance being read, not the last one updated.
EMSCRIPTEN_KEEPALIVE
int db_getMeshBatchCount(int instanceId) {
    extractBatches(instanceId);
    return static_cast<int>(g_ctx.batches.size());
}

EMSCRIPTEN_KEEPALIVE
int db_getMeshBatchVertexCount(int instanceId, int batchIndex) {
    (void)instanceId;
    if (batchIndex < 0 || batchIndex >= static_cast<int>(g_ctx.batches.size())) return 0;
    return static_cast<int>(g_ctx.batches[batchIndex].vertices.size() / es::skeletal::VERTEX_FLOATS);
}

EMSCRIPTEN_KEEPALIVE
int db_getMeshBatchIndexCount(int instanceId, int batchIndex) {
    (void)instanceId;
    if (batchIndex < 0 || batchIndex >= static_cast<int>(g_ctx.batches.size())) return 0;
    return static_cast<int>(g_ctx.batches[batchIndex].indices.size());
}

EMSCRIPTEN_KEEPALIVE
void db_getMeshBatchData(int instanceId, int batchIndex, uintptr_t outVerticesPtr, uintptr_t outIndicesPtr,
                         uintptr_t outTextureIdPtr, uintptr_t outBlendModePtr) {
    (void)instanceId;
    if (batchIndex < 0 || batchIndex >= static_cast<int>(g_ctx.batches.size())) return;

    const es::skeletal::MeshBatch& batch = g_ctx.batches[batchIndex];
    std::memcpy(reinterpret_cast<float*>(outVerticesPtr), batch.vertices.data(),
                batch.vertices.size() * sizeof(float));
    std::memcpy(reinterpret_cast<uint16_t*>(outIndicesPtr), batch.indices.data(),
                batch.indices.size() * sizeof(uint16_t));
    *reinterpret_cast<uint32_t*>(outTextureIdPtr) = batch.texture;
    *reinterpret_cast<int32_t*>(outBlendModePtr) = batch.blendMode;
}

EMSCRIPTEN_KEEPALIVE
void db_getBounds(int instanceId, uintptr_t outXPtr, uintptr_t outYPtr, uintptr_t outWPtr, uintptr_t outHPtr) {
    // From the posed batches: DragonBones reports authored bounds, not the current pose.
    extractBatches(instanceId);
    float minX = 0.0f, minY = 0.0f, maxX = 0.0f, maxY = 0.0f;
    bool any = false;
    for (const auto& batch : g_ctx.batches) {
        for (std::size_t i = 0; i < batch.vertices.size(); i += es::skeletal::VERTEX_FLOATS) {
            const float x = batch.vertices[i];
            const float y = batch.vertices[i + 1];
            if (!any) {
                minX = maxX = x;
                minY = maxY = y;
                any = true;
                continue;
            }
            minX = x < minX ? x : minX;
            maxX = x > maxX ? x : maxX;
            minY = y < minY ? y : minY;
            maxY = y > maxY ? y : maxY;
        }
    }
    *reinterpret_cast<float*>(outXPtr) = minX;
    *reinterpret_cast<float*>(outYPtr) = minY;
    *reinterpret_cast<float*>(outWPtr) = maxX - minX;
    *reinterpret_cast<float*>(outHPtr) = maxY - minY;
}

EMSCRIPTEN_KEEPALIVE
int db_runtimeVersion() { return 5; }

}  // extern "C"
