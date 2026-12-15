// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once


#include "../core/Types.hpp"
#include <string>

// The value type embind returns for array/object results. Web-only: a native
// build compiles this same TU (see cmake/ESEngineSources.cmake) and simply does
// not carry the entry points that return one.
#ifdef __EMSCRIPTEN__
namespace emscripten {
    class val;
}
#endif

namespace esengine {

namespace ecs {
    class Registry;
}


void renderer_init(u32 width, u32 height);
void renderer_resize(u32 width, u32 height);
void renderer_setQualityBudgets(u32 atlasSize, u32 cellSize, u32 cascades, u32 particleLimit);
void renderer_setShadowDistance(f32 distance);
/** The view this frame's shadows are planned for, shared by the cameras that follow (a headset's two eyes); 0 for each camera's
 *  own again. Cleared when the next frame begins. */
void renderer_setShadowView(uintptr_t matrixPtr);
/** Which view of its target the next cameras are, for the history they keep between frames (a headset's eyes share a target);
 *  0 is the only view. */
void renderer_setTemporalView(u32 view);
/** The view the next cameras' scene is culled and collected for (every eye of a headset); 0 for each camera's own again. */
void renderer_setCollectView(uintptr_t matrixPtr);
/** begin() for a camera that draws the scene the previous one collected (renderer_setCollectView), from its own view: the
 *  same arguments. 1 when it opened such a pass; 0 when there was nothing to replay and nothing was opened. */
i32 renderer_beginReplay(uintptr_t matrixPtr, u32 targetHandle, i32 clearFlags, f32 r, f32 g, f32 b, f32 a,
                         i32 clearX, i32 clearY, u32 clearW, u32 clearH);
/** submitAll() for a pass renderer_beginReplay opened: the per-view steps only. */
void renderer_submitReplay(ecs::Registry& registry, i32 vpX, i32 vpY, i32 vpW, i32 vpH);
void renderer_setShadow2DSoftSamples(u32 samples);
bool renderer_setQualityValue(const std::string& name, f32 value);
void renderer_setDepthPrepass(bool on);
/// A sky that lights the scene puts out a directional light below its horizon (RenderFrame::setSkyHorizon); weight 0 is off.
void renderer_setSkyHorizon(f32 upX, f32 upY, f32 upZ, f32 setsBelow, f32 risenAbove, f32 weight);
/** @brief Whether meshes read their probe volume per pixel (true, the default) or per object, holding no probe atlas. */
void renderer_setProbesPerPixel(bool on);
/** @brief What the frame's probe atlas takes on the GPU, in bytes (0 while nothing reads per pixel). */
f64 renderer_getProbeAtlasBytes();
/** @brief Draws that read a probe volume last frame: per pixel when `perPixel`, else per object. */
u32 renderer_getProbeDraws(bool perPixel);
void renderer_setLightingDirect(bool on);
void renderer_setLodDistanceScale(f32 scale);
void renderer_setOcclusionGridSize(u32 size);
void renderer_setTargetPoolIdleBudget(u32 megabytes);
/**
 * Draws whose shader the browser is still compiling are left out, not waited for: a frame never stops for a compile, and what needs the shader
 * appears when it is done (several at once compile side by side, which the waiting form never gives them). Off (the default) is a frame that waits.
 */
void renderer_setAsyncShaderCompile(bool on);
/** How many shaders are still compiling in the background; a loading screen waits for it to reach 0. */
u32 renderer_getPendingShaders();
bool renderer_shaderReady(u32 shaderHandle);
void renderer_setPlanarReflectionQuality(f32 scale, u32 maxSize, f32 updatesPerSecond, bool capAuthored);
void renderer_setParticleDepthGrid(u32 texels);
void renderer_setQualityConstants(f32 x, f32 y, f32 z, f32 w);
std::string renderer_getPlanarReflectionStatus(u32 view, u32 entity);
/**
 * The editor view's lighting. mode 0 = the scene's own lights (the default, and the
 * only one a packaged build ever has); 1 = studio: a neutral sky, a key and a fill, in
 * their place. View state — nothing here is saved with a scene.
 */
void renderer_setViewLighting(u32 mode, f32 rotationDegrees, f32 keyIntensity, f32 fillIntensity,
                              f32 skyIntensity, bool showSky);
void renderer_beginFrame(f32 elapsedSec);
bool renderThread_enabled();
f64 renderThread_fence();
bool renderThread_complete(f64 fence);
void renderThread_flush();
void renderer_setOrigin(f64 x, f64 y, f64 z);
void renderer_setParallaxAnchor(bool set, f64 x, f64 y);
void renderer_begin(uintptr_t matrixPtr, u32 targetHandle, i32 clearFlags,
                    f32 r, f32 g, f32 b, f32 a,
                    i32 clearX, i32 clearY, u32 clearW, u32 clearH);
void renderer_flush();
void renderer_end();
/// Closes the frame — the pair of beginFrame, and where a borrowed swapchain
/// image goes back. Per FRAME, not per camera (see RenderFrame::endFrame).
void renderer_endFrame();

/// The frame's screen-space overlay, drawn once after every camera and after
/// post: begin with the projection the layout domain reaches pixels through,
/// collect, let the host add its own screen geometry, then declare and run it.
void renderer_beginScreenOverlay(uintptr_t projectionPtr, i32 vpX, i32 vpY, u32 vpW, u32 vpH);
void renderer_submitScreenOverlay(ecs::Registry& registry);
/// Asked after begin (and the layers): true, and the pass draws what the overlay already holds - submit nothing until end.
/// @p hostStill is the host's word that the geometry it adds itself is what it was. @see RenderFrame::keepScreenOverlay
bool renderer_keepScreenOverlay(ecs::Registry& registry, bool hostStill);
/// The frame draws the retained labels in its own collects from now on, and renderer_retainedTextSubmit draws nothing.
void renderer_setRetainedTextCollected(bool collected);
void renderer_setRetainedTextCollectedInWorld(ecs::Registry& registry, bool collected);
void renderer_setScreenOverlayEffect(u32 material);
void renderer_endScreenOverlay(u32 targetHandle);
/// Draws what Draw collected after the screen overlay over the whole frame, its UI
/// included, in this pixel rect (see RenderFrame::drawOverScreen).
void renderer_drawOverScreen(i32 vpX, i32 vpY, u32 vpW, u32 vpH, u32 targetHandle);
#ifdef ES_ENABLE_BITMAP_TEXT
#endif
/// Geometry posed by a skeletal runtime (Spine, DragonBones): x,y,u,v,r,g,b,a per
/// vertex, drawn as @p entity's, with its material resolved as a Sprite's is.
// Whether the camera being rendered right now would draw this entity's geometry
// at the local extent it promises to stay inside. A fact, not a permission.
void renderer_entityVisibleToCamera(
    ecs::Registry& registry, u32 entity, i32 layer,
    f32 minX, f32 minY, f32 maxX, f32 maxY, uintptr_t outVisiblePtr);

void renderer_submitSkeletalBatchByEntity(
    ecs::Registry& registry,
    uintptr_t verticesPtr, i32 vertexCount,
    uintptr_t indicesPtr, i32 indexCount,
    u32 textureId, i32 blendMode,
    u32 entity, f32 skelScale, bool flipX, bool flipY,
    i32 layer, f32 depth, u32 materialId
);
void renderer_submitSkeletalBatchByEntityEx(
    ecs::Registry& registry,
    uintptr_t verticesPtr, i32 vertexCount,
    uintptr_t indicesPtr, i32 indexCount,
    u32 textureId, i32 blendMode,
    u32 entity, f32 skelScale, bool flipX, bool flipY,
    i32 layer, f32 depth, u32 materialId, bool premultipliedColor
);
void renderer_submitTextBatch(
    uintptr_t verticesPtr, i32 vertexCount,
    uintptr_t indicesPtr, i32 indexCount,
    u32 textureId, uintptr_t transformPtr,
    u32 entity, i32 layer, f32 depth, i32 glyphMode, u32 cullBit
);
/**
 * @name Retained text
 * @brief Glyph quads handed over once and submitted by the engine each frame (see RetainedText.hpp).
 * @{
 */
/// Starts (or replaces) an entity's retained text: the layout's domain, box and order, with its batches to follow. @p autoKind says the glyph
/// pipeline (@p sdf) was picked from the entity's world scale, which the engine then watches in place of the script.
void renderer_retainedTextBegin(
    u32 entity, i32 sdf, i32 screen, i32 hasBox, i32 layer, f32 boxWidth, f32 boxHeight, i32 autoKind
);
void renderer_retainedTextBeginInWorld(
    ecs::Registry& registry, u32 entity, i32 sdf, i32 screen, i32 hasBox, i32 layer, f32 boxWidth, f32 boxHeight, i32 autoKind
);
/// One batch of glyph quads of the entity begun last: TEXT_VERTEX_FLOATS floats a vertex, whole quads, drawn from atlas page @p pageId and
/// read as @p glyphMode says (TextGlyphMode; 0 is a plain RGBA page, 1 a distance field).
void renderer_retainedTextBatch(
    u32 entity, uintptr_t verticesPtr, i32 vertexCount,
    uintptr_t indicesPtr, i32 indexCount, u32 pageId, i32 glyphMode
);
void renderer_retainedTextBatchInWorld(
    ecs::Registry& registry, u32 entity, uintptr_t verticesPtr, i32 vertexCount,
    uintptr_t indicesPtr, i32 indexCount, u32 pageId, i32 glyphMode
);
/// Forgets an entity's retained text.
void renderer_retainedTextClear(u32 entity);
void renderer_retainedTextClearInWorld(ecs::Registry& registry, u32 entity);
/**
 * @brief The entities whose retained text no longer matches the world, written to @p outPtr as u32s.
 * @details Stale means the entity's domain or box is not the one it was laid out for, or its world scale now picks the other glyph pipeline. An entity that is gone is dropped here and not reported.
 * @return How many were written, at most @p capacity.
 */
i32 renderer_retainedTextStale(ecs::Registry& registry, uintptr_t outPtr, i32 capacity);
/// How long an automatic label's scale stays at 1:1 before it goes back from SDF to bitmaps, in seconds (0 at once, at most 10). Not finite
/// restores the default (RETAINED_TEXT_BITMAP_SETTLE_SECONDS).
void renderer_setTextBitmapSettle(f32 seconds);
/// Submits every retained label of one domain into the open list: its matrix, order, opacity and cull bit read off the entity, its quads clipped
/// against @p projectionPtr (16 floats; 0 for no clipping).
void renderer_retainedTextSubmit(ecs::Registry& registry, i32 screen, uintptr_t projectionPtr);
/** @} */
void meshRenderer_setGeometry(
    ecs::Registry& registry, u32 entity,
    uintptr_t posUvPtr, u32 vertexCount,
    uintptr_t colorsPtr,
    uintptr_t indicesPtr, u32 indexCount
);
/** @brief Upload inline geometry and report whether the core accepted it. */
bool meshRenderer_trySetGeometry(
    ecs::Registry& registry, u32 entity,
    uintptr_t posUvPtr, u32 vertexCount,
    uintptr_t colorsPtr,
    uintptr_t indicesPtr, u32 indexCount
);
/** @brief The placements of a MeshInstances: sixteen f32 an instance (see the component). Empty clears the set. */
void meshInstances_set(ecs::Registry& registry, u32 entity, uintptr_t dataPtr, u32 count);
/** @brief Geometry from an .esmesh channel table; returns its handle, 0 on failure. */
u32 mesh_createFromChannels(uintptr_t channelsPtr, u32 channelCount, u32 vertexStride,
                            uintptr_t vertexPtr, u32 vertexBytes,
                            uintptr_t indexPtr, u32 indexCount,
                            f32 minX, f32 minY, f32 minZ,
                            f32 maxX, f32 maxY, f32 maxZ,
                            uintptr_t bindPtr, u32 bindFloats,
                            uintptr_t morphPtr, u32 morphFloats,
                            u32 morphTargets, u32 morphNormals);
/** @brief Releases a mesh and the buffers it owns. */
/** @brief Puts replayed geometry behind an EXISTING mesh handle after a device
 *         loss. Returns @p targetHandle on success, 0 on failure — never a new
 *         handle, which is the whole reason this is not mesh_createFromChannels. */
u32 mesh_rematerializeFromChannels(u32 targetHandle,
                                   uintptr_t channelsPtr, u32 channelCount, u32 vertexStride,
                                   uintptr_t vertexPtr, u32 vertexBytes,
                                   uintptr_t indexPtr, u32 indexCount,
                                   f32 minX, f32 minY, f32 minZ,
                                   f32 maxX, f32 maxY, f32 maxZ,
                                   uintptr_t bindPtr, u32 bindFloats,
                                   uintptr_t morphPtr, u32 morphFloats,
                                   u32 morphTargets, u32 morphNormals);

/**
 * @brief Gives a mesh its cluster hierarchy: `clusterCount` 48-byte records (lod::Cluster) and the indices of every
 *        level, the mesh's own first. Returns 1, or 0 where the engine refused it and the mesh stays drawn whole.
 */
u32 mesh_setClusters(u32 meshHandle, uintptr_t clustersPtr, u32 clusterCount, uintptr_t indexPtr, u32 indexCount);

/**
 * @brief Gives a skinned mesh the chunks it is drawn in: `chunkCount` records of three u32 (first index, index count, bones
 *        named) and every chunk's bones in turn as u16 indices into the bind matrices. Returns 1, or 0 where the engine
 *        refused them and a mesh bound to more joints than one draw carries is drawn static.
 */
u32 mesh_setSkinChunks(u32 meshHandle, uintptr_t chunksPtr, u32 chunkCount, uintptr_t bonesPtr, u32 boneCount);

/**
 * @brief A mesh drawn from `sourceHandle`'s vertices through `indexCount` u32 triangle indices of its own (numbering the
 *        source's vertices), which follows the source when it is realized again. Returns its handle, or 0 where the source
 *        names no mesh of its own vertices or an index names a vertex it does not have. Given back with mesh_release.
 */
u32 mesh_createBorrowing(u32 sourceHandle, uintptr_t indexPtr, u32 indexCount);

void mesh_release(u32 meshHandle);

/** @brief Registers a baked environment (27 irradiance floats + a reflection atlas,
 *         which holds `columns` pyramids side by side). */
u32 environment_create(uintptr_t shPtr, u32 specularHandle, f32 faceSize, u32 mipCount,
                       f32 maxRange, u32 columns);
void environment_setSky(u32 environmentHandle, u32 skyHandle);
/** @brief Gives an environment its separated sun: the sky's irradiance without it
 *         (27 floats), the direction toward it and its irradiance over pi. */
void environment_setSun(u32 environmentHandle, uintptr_t skyShPtr, f32 dx, f32 dy, f32 dz,
                        f32 r, f32 g, f32 b);

/** @brief Releases an environment; its atlas is an ordinary texture and outlives it. */
/** @brief How much of the ground's bounce a face turned from the sun loses under this environment, 0..1 (0: all of it reaches it). */
void environment_setGroundShade(u32 environmentHandle, f32 shade);
void environment_setGroundUp(u32 environmentHandle, f32 x, f32 y, f32 z);

void environment_release(u32 environmentHandle);

/** @brief The environment the sky lights the scene with, 0 for none: an Ambient light that names no
 *         environment of its own lights with it (the Sky Atmosphere's Light the Scene). */
void renderer_setSkyEnvironment(u32 environmentHandle);

/** @brief Registers a grid of baked irradiance: `x*y*z*27` floats, x fastest. */
u32 probe_volume_create(i32 resX, i32 resY, i32 resZ, uintptr_t shPtr);

/** @brief Registers a sparse grid of baked irradiance: `brickCount` bricks of four ints (first finest-brick cell
 *         x, y, z and span) at `bricksPtr`, and `brickCount*125*27` floats at `shPtr`, brick after brick. */
u32 probe_volume_createBricks(i32 resX, i32 resY, i32 resZ, i32 brickCount, uintptr_t bricksPtr, uintptr_t shPtr);

/** @brief Releases a probe volume. */
void probe_volume_release(u32 volumeHandle);

/** @brief The finest grid's probes along x, y and z, as three ints at `outPtr`. False for no such volume. */
bool probe_volume_getResolution(u32 volumeHandle, uintptr_t outPtr);

/** @brief A sparse volume's bricks, four ints each (first finest-brick cell x, y, z and span), up to `maxBricks` of
 *         them at `outPtr`. Returns how many it has: 0 for a dense volume or none, more than `maxBricks` when cut short. */
i32 probe_volume_getBricks(u32 volumeHandle, uintptr_t outPtr, i32 maxBricks);

/** @brief Gives a probe grid how much of the sky each probe sees: nine floats per probe, in the order its
 *         irradiance is (grid order, or brick after brick for a sparse grid; a bake with sky occlusion). The grid's irradiance then holds the lights alone, and the
 *         frame's sky is added through this. */
void probe_volume_setSkyVisibility(u32 volumeHandle, uintptr_t visibilityPtr);
/** @brief Freezes every MeshRenderer in the world; returns how many were frozen. */
u32 meshRenderer_makeAllResident(ecs::Registry& registry);
/** @brief Points every MeshRenderer at one resident mesh; returns how many. */
u32 meshRenderer_setMeshAll(ecs::Registry& registry, u32 meshHandle);
/** @brief Points every MeshRenderer at one material; returns how many. */
u32 meshRenderer_setMaterialAll(ecs::Registry& registry, u32 materialId);
#ifdef ES_ENABLE_PARTICLES
#endif
void renderer_updateTransforms(ecs::Registry& registry);
void renderer_setEntityDrawOrder(ecs::Registry& registry, uintptr_t entitiesPtr, u32 count);
void renderer_submitAll(ecs::Registry& registry, i32 vpX, i32 vpY, i32 vpW, i32 vpH);
#ifdef ES_ENABLE_PARTICLES
bool particle_update(ecs::Registry& registry, f32 dt);
u32 particle_collisionQueryCount();
// @heapreturn esengine::particle_collisionQueryCount() * 40
uintptr_t particle_collisionQueries();
u32 particle_collisionEventCount();
// @heapreturn esengine::particle_collisionEventCount() * 56
uintptr_t particle_collisionEvents();
u32 particle_collisionStatsCount();
// @heapreturn esengine::particle_collisionStatsCount() * 40
uintptr_t particle_collisionStats();
void particle_collisionResolve(ecs::Registry& registry, uintptr_t ptr, u32 count);
void particle_collisionSetBudget(u32 queries, u32 events, bool debug);
void particle_play(ecs::Registry& registry, u32 entity);
void particle_stop(ecs::Registry& registry, u32 entity);
void particle_reset(ecs::Registry& registry, u32 entity);
void particle_forgetEmitter(ecs::Registry& registry, u32 entity);
/// Spawn @p count of an emitter's particles at a world point now (normal: the shape's +Y, zero = the entity's own turn).
/// Returns how many were spawned.
u32 particle_emitAt(ecs::Registry& registry, u32 entity, u32 count, f32 px, f32 py, f32 pz,
                    f32 nx, f32 ny, f32 nz, f32 vx, f32 vy, f32 vz);
u32 particle_getAliveCount(u32 entity);
void particle_set_color_lut(u32 entity, uintptr_t ptr, i32 count);
void particle_set_size_lut(u32 entity, uintptr_t ptr, i32 count);
/** Speed-over-life multiplier LUT: scales the step, never the forces. */
void particle_set_speed_lut(u32 entity, uintptr_t ptr, i32 count);
/** Burst schedule: `count` pairs of (seconds, particles) at `ptr`; 0 clears. */
void particle_set_bursts(u32 entity, uintptr_t ptr, i32 count);

// Registry-explicit particle controls and readbacks.
u32 particle_collisionQueryCountInWorld(ecs::Registry& registry);
// @heapreturn esengine::particle_collisionQueryCountInWorld(esn_reg()) * 40
uintptr_t particle_collisionQueriesInWorld(ecs::Registry& registry);
u32 particle_collisionEventCountInWorld(ecs::Registry& registry);
// @heapreturn esengine::particle_collisionEventCountInWorld(esn_reg()) * 56
uintptr_t particle_collisionEventsInWorld(ecs::Registry& registry);
u32 particle_collisionStatsCountInWorld(ecs::Registry& registry);
// @heapreturn esengine::particle_collisionStatsCountInWorld(esn_reg()) * 40
uintptr_t particle_collisionStatsInWorld(ecs::Registry& registry);
void particle_collisionSetBudgetInWorld(ecs::Registry& registry, u32 queries, u32 events, bool debug);
u32 particle_getAliveCountInWorld(ecs::Registry& registry, u32 entity);
void particle_setColorLutInWorld(ecs::Registry& registry, u32 entity, uintptr_t ptr, i32 count);
void particle_setSizeLutInWorld(ecs::Registry& registry, u32 entity, uintptr_t ptr, i32 count);
void particle_setSpeedLutInWorld(ecs::Registry& registry, u32 entity, uintptr_t ptr, i32 count);
void particle_setBurstsInWorld(ecs::Registry& registry, u32 entity, uintptr_t ptr, i32 count);
#endif
void trail_update(ecs::Registry& registry, f32 dt);
void trail_clear(ecs::Registry& registry, u32 entity);
/** Advances every SpringBone chain: call after the animation has posed the skeleton, before the frame is drawn. */
void springbone_update(ecs::Registry& registry, f32 dt);
/** Puts a chain back at its animated pose on its next frame (a teleport, a respawn). */
void springbone_reset(ecs::Registry& registry, u32 entity);
/** Copies a chain's particles for the editor to draw and returns how many (seven floats each; see SpringBoneSystem::snapshot); read them at springbone_snapshotData(). */
/** Gives a chain's bones back as the animation had them and forgets its state: what ends a preview. */
void springbone_release(ecs::Registry& registry, u32 entity);
u32 springbone_snapshot(ecs::Registry& registry, u32 entity);
u32 springbone_snapshotCount();
// @heapreturn esengine::springbone_snapshotCount() * 28
uintptr_t springbone_snapshotData();
u32 springbone_snapshotCountInWorld(ecs::Registry& registry);
// @heapreturn esengine::springbone_snapshotCountInWorld(esn_reg()) * 28
uintptr_t springbone_snapshotDataInWorld(ecs::Registry& registry);
void renderer_setStage(i32 stage);
u32 renderer_createTarget(u32 width, u32 height, i32 flags);
u32 renderer_getTargetDepthTexture(u32 handle);
void renderer_releaseTarget(u32 handle);
u32 renderer_getTargetTexture(u32 handle);
/// Draws a material through a PostProcess shader into a rect of a render target before the next scene (RenderFrame::queueMaterialBake);
/// a0..a3 and b0..b3 are the shader's u_bakeA and u_bakeB. The ticket for renderer_materialBakeState.
u32 renderer_queueMaterialBake(u32 material, u32 shader, u32 target, u32 x, u32 y, u32 w, u32 h,
                               f32 a0, f32 a1, f32 a2, f32 a3, f32 b0, f32 b1, f32 b2, f32 b3);
/// 0 waiting, 1 drawn, -1 not drawable; a drawn or failed ticket is forgotten once asked.
i32 renderer_materialBakeState(u32 ticket);
bool renderer_hasQueuedMaterialBakes();
/// Cancels queued material bakes while keeping the target and its contents.
void renderer_cancelMaterialBakesFor(u32 target);
/// Attach an additive, instanced projection to the just-queued material bake. Both run before the scene.
bool renderer_projectMaterialBake(u32 ticket, u32 material, u32 target, u32 instances);
u32 renderer_getDrawCalls();
/// Every draw the GPU was asked for in the last frame, every pass included (shadows, prepass, reflections, post-processing).
u32 renderer_getGpuDrawCalls();

/** @brief Scene draws the last frame left out because a program they use was still compiling in the background. */
u32 renderer_getDrawsWaitingForProgram();

/** @brief What each program still compiling in the background is, one per line: its id and what it was made for. */
std::string renderer_getPendingProgramLabels();
/// Copy min XYZ then max XYZ for the live resident or inline geometry. False for empty bounds.
bool meshRenderer_copyLocalBounds(ecs::Registry& registry, u32 entity, uintptr_t outputPtr);
#ifdef __EMSCRIPTEN__
/// GPU objects the device has not destroyed, for the resource census. Null when
/// no device is initialized — absent counters, not zeroed ones.
emscripten::val renderer_getLiveObjects();
/// Local bounds of what a MeshRenderer draws (resident geometry, else the inline
/// payload). Null when it draws nothing — an editor boxes it by its icon then.
emscripten::val meshRenderer_localBounds(ecs::Registry& registry, u32 entity);
#endif
u32 renderer_getTriangles();
u32 renderer_getSprites();
u32 renderer_getSkeletal();
u32 renderer_getText();
u32 renderer_getMeshes();
u32 renderer_getCulled();
f32 renderer_getGpuTimeMs();
/** Time this frame has spent waiting for a swapchain image (`GfxDevice::surfaceWaitMs`); 0 with a render thread, whose
 *  wait is not the game thread's. */
f32 renderer_getSurfaceWaitMs();
/** CPU time the last present ran on the game thread (`GfxDevice::presentWorkMs`): the driver work a GLES swap or a Vulkan
 *  present does there, outside the frame's own run. 0 when not known, and with a render thread, whose present is not the
 *  game thread's. */
f32 renderer_getPresentWorkMs();
void engine_setCpuProfiling(bool on);
/** Reseed the engine's randomness (core/RandomSource.hpp) so a run reproduces.
 *  Unset, every run differs — which is what a player wants of particles. */
void engine_setRandomSeed(u32 seed);
std::string engine_getCpuScopes();

std::string engine_getCounters();
std::string engine_getGpuScopes();
f64 renderer_getTextureBytes();
f64 renderer_getEstimatedGpuBytes();

/** @brief The renderer's current program-readiness epoch. A readiness record
 *         stamped with an older one names programs that may be gone. */
f64 renderer_programEpoch();

/** @brief Which generation of the GPU device is current. Not part of a readiness
 *         claim — the guard that says the claim was taken on one device. */
f64 renderer_deviceGeneration();

/**
 * @brief Readies the mesh programs a prepared cell requires, and reports what a
 *        readiness claim must record (layout in the .cpp).
 * @details A generation or epoch that moves underneath voids the claim: one
 *          assembled from two reads of different worlds is worse than none.
 */
void engine_prepareMeshPrograms(u32 rowsPtr, u32 count, u32 outPtr);
void renderer_setClearColor(f32 r, f32 g, f32 b, f32 a);
void renderer_setViewport(i32 x, i32 y, i32 w, i32 h);
void renderer_setYSortLayers(u32 mask);
/** Permit compute jobs to overlap independent graphics passes on a capable native device. */
void renderer_setAsyncComputeEnabled(bool enabled);
bool renderer_supportsAsyncCompute();
bool renderer_getAsyncComputeEnabled();
/**
 * @brief The project's skin cache: on or off, which meshes go through it when their MeshSkin says Auto (0 every one, 1 only those
 *        that say Enabled), and the memory it may hold in megabytes. A device without compute poses every skin in the vertex stage.
 */
void renderer_setSkinCache(i32 enabled, i32 behavior, f32 maxMegabytes);
/** @brief The skin cache's state: 0 active, 1 meshes held, 2 bytes held, 3 refused this frame by the budget, 4 posed this frame, 5 draws this frame that read a posed copy. */
f64 renderer_getSkinCacheStat(i32 which);
void renderer_setTreeSortLayers(u32 mask);
/** 2.5D opt-in: bit i ⇒ layer i resolves by real depth. Same shape as y-sort. */
void renderer_setDepthLayers(u32 mask);
/** Sorting layers the next collect draws (bit i = layer i). Set per camera. */
void renderer_setCullingMask(u32 mask);
/** Names the view the next collect looks from, which its LOD levels are remembered
 *  under. Set per camera, before renderer_submitAll; 0 = the shared default view. */
void renderer_setViewId(u32 view);
/** Sets the perspective camera's authored clip distances after begin and before scene collection. */
void renderer_setPerspectiveClipPlanes(f32 nearPlane, f32 farPlane);
u32 renderer_getWidePerspectiveDepthRatio();
/** Where the screen's frames go: a framebuffer the platform owns (an immersive XR session's layer), by the backend's own name
 *  for it, or 0 for the default one. 1 when this backend draws there; 0 when it cannot (a swapchain), and nothing changed. */
i32 renderer_setScreenTarget(u32 nativeName);

/**
 * @brief What @p view decided about @p entity's LOD, into six floats at
 *        @p outPtr: level, the level the bare thresholds ask for, how many
 *        stand-ins are reachable, screen size, the level fading out (-1 when settled), and fade progress.
 *
 * @details A level of -1 is culled. Returns 0 when this view has not measured the
 *          entity, which is not level 0 and must not be shown as one.
 */
i32 renderer_lodInspect(u32 view, u32 entity, uintptr_t outPtr);
/** Read the decision recorded in this registry, independent of the last world submitted. */
i32 renderer_lodInspectInWorld(ecs::Registry& registry, u32 view, u32 entity, uintptr_t outPtr);
/** @brief What the last frames drew of `entity`'s Cluster LOD mesh: triangles and clusters, two u32 at `outPtr`; 0 when
 *         it has none drawn lately. */
i32 renderer_clusterInspect(u32 entity, uintptr_t outPtr);
/** @brief 1 while the GPU is still working on the frame last ended (GfxDevice::framePending); asks without waiting. */
i32 renderer_framePending();

/**
 * @brief Draw @p level for @p entity in @p view instead of the chosen one; a
 *        negative @p level goes back to the view's own choice.
 */
void renderer_setLodPreview(u32 view, u32 entity, i32 level);
/** Set or release the preview for this registry's entity in this view. */
void renderer_setLodPreviewInWorld(ecs::Registry& registry, u32 view, u32 entity, i32 level);

/**
 * @brief Hand @p entity's Impostor the atlas it draws from: @p texture holds @p frames x @p frames pictures.
 * @details A zero texture takes it away, and the mesh is drawn as itself at any size.
 */
void renderer_setImpostorAtlas(u32 entity, u32 texture, u32 frames);

/**
 * @brief What size each texture was asked for since the last call, as `handle:side` pairs joined by commas, and the record starts again.
 * @details `side` is the texels across a view needs for a texel to be about a pixel where it drew a mesh with that texture (texture
 *          streaming reads it). Empty when nothing was drawn with a mesh texture.
 */
std::string renderer_takeTextureWants();

/** Capture the scene around (x, y, z) into six face-pixel faces, one a frame (RenderFrame::requestProbeCapture). */
void renderer_requestProbeCapture(f64 x, f64 y, f64 z, u32 face);
/** 0 = not yet, 1 = ready to take, 2 = none asked for or it failed. Between frames only. */
i32 renderer_pollProbeCapture();
/** Copies the capture (six faces side by side, RGBM RGBA8, rows bottom-up) to @p dst; false when it does not fit or is not ready. */
bool renderer_takeProbeCapture(uintptr_t dst, u32 bytes);
/** The grid the volume on @p entity reads instead of its own (a capture's); 0 stops. */
void renderer_setProbeVolumeOverride(u32 entity, u32 volumeHandle);
/** The volume on @p entity reflects column @p slot of @p environmentHandle (an atlas of captures, column 0 the sky); 0 stops. */
void renderer_setProbeVolumeReflection(u32 entity, u32 environmentHandle, u32 slot);

/** How many world units make a metre: what an inverse-square light measures distance in. */
void renderer_setWorldUnitsPerMeter(f32 units);

/**
 * @brief Shade a view's meshes as authored (0), as neutral clay (1), as flat albedo (2), as wireframe (3), or as clay
 *        lit by the lights alone (4) or by everything that is not a light (5).
 * @details View state, like the LOD preview beside it: the same scene drawn through
 *          another view keeps its own look. Out-of-range modes mean authored.
 */
void renderer_setViewShading(u32 view, i32 mode);

/** @brief The editor's selection in `view`, outlined on screen: `count` entity ids at `idsPtr`; zero clears it. */
void renderer_setViewSelection(u32 view, uintptr_t idsPtr, u32 count);

/**
 * @brief Give meshes realized from now on an edge buffer, for a wireframe view.
 * @details A second index buffer per mesh, so off unless an editor asks, and asked BEFORE
 *          the assets load: a mesh realized earlier has none and is drawn filled instead.
 */
void renderer_setMeshEdgeBuffers(bool enabled);

/**
 * @brief Colour one skinned entity in a view by how much a joint moves each vertex.
 * @details @p joint indexes the mesh's own bind matrices, the order its Joints channel uses; a
 *          negative joint goes back to no entity. A view that is not the editor's never asks.
 */
void renderer_setViewSkinWeights(u32 view, u32 entity, i32 joint);

/**
 * @brief What the light cap did to @p entity last frame, into nine floats at
 *        @p outPtr: accepted, refusal, limit, requested, refusedCount, then whether
 *        a light cast the environment's sun and the aim it took.
 *
 * @details Returns 0 before any frame has collected lights, which is not a frame
 *          that refused none.
 */
i32 renderer_lightStatus(u32 entity, uintptr_t outPtr);
i32 renderer_primarySun(uintptr_t outPtr);

/**
 * @brief What the shadow atlas gave @p entity last frame, into five floats at
 *        @p outPtr: requested, granted, refusal, deniedCasters, reducedCasters.
 *
 * @details `granted` below `requested` and above zero is a REDUCTION — a sun that
 *          kept two cascades of four still casts. Zero is a denial. Returns 0
 *          when this entity asked the atlas for nothing.
 */
i32 renderer_shadowStatus(u32 entity, uintptr_t outPtr);
/** Project colorSpace: 1 = linear-light rendering (set before shaders compile). */
void renderer_setColorSpace(u32 linear);
void renderer_diagnose();


void gl_enableErrorCheck(bool enabled);
u32 gl_checkErrors(const std::string& context);

void renderer_captureNextFrame();

/** Books the next completed frame for readback; poll + take it. */
u32 renderer_captureFrame(u32 w, u32 h);
/** Books a readback of a render target's colour (w*h, bottom-up RGBA): poll it with renderer_pollFrameCapture. 0 when there is none. */
u32 renderer_captureTarget(u32 target, u32 w, u32 h);
/**
 * @brief The overhead cover map the last frame drew (what stands over each place, for rain): writes its view-projection (16 floats,
 *        column-major) at @p matrixOut and returns its colour texture's device id, or 0 when there is none. @p sizeOut takes its side.
 */
u32 renderer_rainCover(uintptr_t matrixOut, uintptr_t sizeOut);
/** Copies a ready target capture into @p dest (w*h*4 bytes, bottom-up RGBA) and releases it. */
bool renderer_takeTargetCapture(u32 handle, uintptr_t dest, u32 destSize);
i32 renderer_pollFrameCapture(u32 handle);
bool renderer_takeFrameCapture(u32 handle, uintptr_t dest, u32 destSize);
u32 renderer_getCapturedFrameSize();
uintptr_t renderer_getCapturedFrameData();
uintptr_t renderer_getCapturedEntities();
u32 renderer_getCapturedEntityCount();
uintptr_t renderer_getCapturedTextures();
u32 renderer_getCapturedTextureCount();
u32 renderer_getCapturedPassCount();
bool renderer_hasCapturedData();

void renderer_replayToDrawCall(i32 drawCallIndex);
bool renderer_snapshotMatchesCapture();
i32 renderer_pollSnapshotReadback();
uintptr_t renderer_getSnapshotPtr();
u32 renderer_getSnapshotSize();
u32 renderer_getSnapshotWidth();
u32 renderer_getSnapshotHeight();

/** The captured frame and the replay snapshot copied into the caller's buffer,
 *  for a host whose script cannot read engine memory (native). False when there
 *  is nothing to copy or @p destSize is too small for it. */
bool renderer_copyCapturedRecords(uintptr_t dest, u32 destSize);
bool renderer_copyCapturedEntities(uintptr_t dest, u32 destSize);
bool renderer_copyCapturedTextures(uintptr_t dest, u32 destSize);
bool renderer_copySnapshot(uintptr_t dest, u32 destSize);

// A skeletal preview is owned by whoever created it: every call names the
// handle, so two of them cannot reach each other and there is no "current" one.
u32 renderer_createSkeletalPreview(i32 w, i32 h);
i32 renderer_submitSkeletalPreviewBatch(
    u32 preview,
    uintptr_t verticesPtr, i32 vertexCount,
    uintptr_t indicesPtr, i32 indexCount,
    u32 textureId, i32 blendMode, uintptr_t transformPtr,
    i32 layer, f32 depth, u32 materialId);
i32 renderer_submitSkeletalPreviewBatchEx(
    u32 preview,
    uintptr_t verticesPtr, i32 vertexCount,
    uintptr_t indicesPtr, i32 indexCount,
    u32 textureId, i32 blendMode, uintptr_t transformPtr,
    i32 layer, f32 depth, u32 materialId, bool premultipliedColor);
i32 renderer_renderSkeletalPreview(u32 preview, uintptr_t viewProjectionPtr);
i32 renderer_pollSkeletalPreview(u32 preview);
uintptr_t renderer_getSkeletalPreviewPtr(u32 preview);
u32 renderer_getSkeletalPreviewSize(u32 preview);
u32 renderer_getSkeletalPreviewWidth(u32 preview);
u32 renderer_getSkeletalPreviewHeight(u32 preview);
void renderer_destroySkeletalPreview(u32 preview);

bool renderer_renderMaterialPreview(u32 materialId, i32 w, i32 h, u32 meshId, u32 textureId);
bool renderer_renderMeshPreview(u32 meshId, i32 w, i32 h);
bool renderer_renderMeshSetPreview(uintptr_t meshesPtr, uintptr_t materialsPtr, i32 count, i32 w, i32 h);
/** A whole registry into the preview target: as a camera with the world view-projection sees it, then its
 *  screen-space UI through the screen projection (0 for none). Both are 16 floats, column-major. @p studio 1
 *  lights it with the studio rig at its defaults, 0 with the registry's own lights. */
bool renderer_renderRegistryPreview(ecs::Registry& registry, uintptr_t worldViewProjectionPtr,
                                    uintptr_t screenProjectionPtr, i32 studio, i32 w, i32 h);

/** @brief The angle the next mesh or material preview is seen from, degrees: yaw about up, pitch above the horizon. */
void renderer_setPreviewOrbit(f32 yawDegrees, f32 pitchDegrees);
i32 renderer_pollPreviewReadback();
/** Draws the last preview left out because their program was still compiling: 0 when the picture is whole, else take it again later. */
u32 renderer_getPreviewWaitingForPrograms();
uintptr_t renderer_getPreviewPtr();
u32 renderer_getPreviewSize();
u32 renderer_getPreviewWidth();
u32 renderer_getPreviewHeight();

void renderer_setTextureParams(u32 textureId, i32 minFilter, i32 magFilter, i32 wrapS, i32 wrapT);

i32 registry_getCanvasEntity(ecs::Registry& registry);
#ifdef __EMSCRIPTEN__
emscripten::val registry_getCanvasEntities(ecs::Registry& registry);
emscripten::val registry_getCameraEntities(ecs::Registry& registry);
emscripten::val getChildEntities(ecs::Registry& registry, u32 entity);
#endif
u32 registry_getGeneration(ecs::Registry& registry, u32 entity);
u32 registry_watchEntityChanges(ecs::Registry& registry);
void registry_unwatchEntityChanges(ecs::Registry& registry, u32 reader);
double registry_entityChangeSequence(ecs::Registry& registry);
double registry_entityChangeResetEpoch(ecs::Registry& registry);
double registry_componentMutationRevision(ecs::Registry& registry, u32 component, bool topology);
u32 registry_hierarchyRevision(ecs::Registry& registry);
// Query Parent or Children membership, including inactive entities. (0, 0)
// returns the required capacity; a short or invalid destination returns -1.
int registry_readHierarchyMembers(ecs::Registry& registry, bool children, uintptr_t outputPtr, int capacity);
// Read effective inactive handles. (0, 0) queries capacity; invalid destinations return -1.
int registry_readInactiveEntities(ecs::Registry& registry, uintptr_t outputPtr, int capacity);
// Output contains entity/flags/component-type rows. Returns -1 when the cursor or capacity
// cannot cover the retained history; the caller must perform a full refresh.
int registry_readEntityChanges(ecs::Registry& registry, double after, uintptr_t outputPtr, int capacity);
// Stamps count components as written now, named by (component type id, entity) u32 pairs at pairsPtr: a script's writes, handed
// over in one call rather than one call each (see World's engine stamps).
void registry_markComponentsChanged(ecs::Registry& registry, uintptr_t pairsPtr, int count);
// Read composed world poses for valid, active entities with a Transform.
// Output has room for count EntityPose2D rows; returns the number written.
int registry_readWorldPoses2D(ecs::Registry& registry, uintptr_t entitiesPtr, int count, uintptr_t outputPtr);
void registry_batchSyncPhysicsTransforms(ecs::Registry& registry, uintptr_t bufferPtr, int count, float ppu);

}  // namespace esengine

