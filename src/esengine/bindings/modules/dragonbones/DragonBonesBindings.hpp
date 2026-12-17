// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    DragonBonesBindings.hpp
 * @brief   The DragonBones module's exported ABI, declared apart from its bodies.
 *
 * A native host calls these through QuickJS wrappers EHT generates from this
 * header; an ABI declared only in the .cpp links into the host but cannot be
 * called from it. `@heapreturn` marks an entry that writes through caller-allocated
 * pointers, so the generator marshals rather than returns.
 */
#pragma once

#include <cstddef>
#include <cstdint>

extern "C" {

// — Resources ——————————————————————————————————————————————————————————————
int db_loadSkeleton(uintptr_t skeletonPtr, int skeletonLen, uintptr_t atlasPtr, int atlasLen);
const char* db_getLastError();
void db_unloadSkeleton(int handle);
/** `["armatureA","armatureB"]` — a DragonBones file names more than one. */
const char* db_getArmatures(int handle);
const char* db_getAtlasImageName(int handle);
void db_setAtlasTexture(int handle, uint32_t textureId);

// — Instances ——————————————————————————————————————————————————————————————
int db_createInstance(int skeletonHandle, const char* armatureName);
void db_destroyInstance(int instanceId);

// — Animation ——————————————————————————————————————————————————————————————
/** `playTimes`: -1 keeps what the data says, 0 loops, n plays n times. */
int db_playAnimation(int instanceId, const char* name, int playTimes);
/** Where Spine would set a mix duration: DragonBones fades at the moment of play. */
int db_fadeInAnimation(int instanceId, const char* name, float fadeSeconds, int playTimes);
void db_stopAnimation(int instanceId, const char* name);
void db_setTimeScale(int instanceId, float scale);
/** Per-entity tint, multiplied onto each slot's authored colour (1,1,1,1 = as drawn). */
void db_setColor(int instanceId, float r, float g, float b, float a);
void db_update(int instanceId, float dt);
const char* db_getAnimations(int instanceId);
/** The bone names in armature order, a parent before its children. */
const char* db_getBones(int instanceId);
/** @heapreturn outPtr: five floats a bone — parent index (-1 for a root), x, y, degrees, length; returns the count */
int db_getBonePoses(int instanceId, uintptr_t outPtr, int capacity);

// — Geometry readback ——————————————————————————————————————————————————————
int db_getMeshBatchCount(int instanceId);
int db_getMeshBatchVertexCount(int instanceId, int batchIndex);
int db_getMeshBatchIndexCount(int instanceId, int batchIndex);
/** @heapreturn outVerticesPtr, outIndicesPtr, outTextureIdPtr, outBlendModePtr */
void db_getMeshBatchData(int instanceId, int batchIndex, uintptr_t outVerticesPtr, uintptr_t outIndicesPtr,
                         uintptr_t outTextureIdPtr, uintptr_t outBlendModePtr);
/** @heapreturn outXPtr, outYPtr, outWPtr, outHPtr */
void db_getBounds(int instanceId, uintptr_t outXPtr, uintptr_t outYPtr, uintptr_t outWPtr, uintptr_t outHPtr);
/** The DragonBones data format this runtime reads, for the SDK's version gate. */
int db_runtimeVersion();

}  // extern "C"
