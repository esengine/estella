// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    SpineRuntime.hpp
 * @brief   What a vendored Spine runtime owes the module, implemented once per release.
 *
 * The backend is chosen at link time, not through a vtable, so a backend missing a
 * function fails to link. Skeleton and Instance stay incomplete on purpose: the
 * entry layer holds them by pointer and cannot depend on one release's layout.
 */
#pragma once

#include <cstdint>
#include <memory>
#include <string>

#include "./SkeletalModule.hpp"

// A web side module carries one release and keeps the plain name; a native host
// carries every release and compiles each backend into its own namespace, as each
// spine-c release gets its own C names (native/spine/SpineCRename*.hpp).
#ifndef ES_SPINE_NS
#define ES_SPINE_NS spine
#endif

namespace es::ES_SPINE_NS {

/** A loaded skeleton: its atlas, its data, and the mix table instances share. */
struct Skeleton;

struct Instance;

void destroy(Skeleton* skeleton);
void destroy(Instance* instance);

/// So every error path that bails mid-construct still frees.
struct SkeletonDeleter {
    void operator()(Skeleton* p) const { destroy(p); }
};
struct InstanceDeleter {
    void operator()(Instance* p) const { destroy(p); }
};
using SkeletonPtr = std::unique_ptr<Skeleton, SkeletonDeleter>;
using InstancePtr = std::unique_ptr<Instance, InstanceDeleter>;

enum class ConstraintKind { Ik, Transform, Path };

/**
 * Always per-axis, as Spine 4.0+ stores them. A pre-4.0 runtime folds these into
 * its single mixes on the way in and mirrors them on the way out, so the SDK sees
 * one shape.
 */
struct TransformMix {
    float rotate = 0.0f, x = 0.0f, y = 0.0f;
    float scaleX = 0.0f, scaleY = 0.0f, shearY = 0.0f;
};

struct PathMix {
    float position = 0.0f, spacing = 0.0f;
    float rotate = 0.0f, x = 0.0f, y = 0.0f;
};

/**
 * Numbered as the SDK decodes them (SPINE_TYPE_MAP in SpinePlugin.ts), which is
 * 4.x's numbering; runtimes that differ translate onto it.
 */
enum class EventKind {
    Start = 0,
    Interrupt = 1,
    End = 2,
    Complete = 3,
    Dispose = 4,
    Event = 5,
};

struct Event {
    const void* source = nullptr;
    EventKind kind = EventKind::Event;
    int track = 0;
    float floatValue = 0.0f;
    int intValue = 0;
    /// Borrowed from the runtime's own data; valid until the skeleton unloads.
    const char* animation = nullptr;
    const char* name = nullptr;
    const char* stringValue = nullptr;
};

/// The module is a singleton, so its collector is process-wide rather than per instance.
using EventSink = void (*)(const Event&);

const void* eventSource(Instance* instance);

/**
 * One colour covers each emission, since Spine's colour is per attachment.
 * `blendMode` is 0 normal, 1 additive, 2 multiply, 3 screen, and 4 / 5 for the
 * premultiplied twins of the first two, as the engine's renderer reads it.
 */
using TriangleSink = es::skeletal::TriangleSink;

/**
 * A premultiplied (`pma: true`) page changes the blend only for normal and additive
 * (source factor ONE: codes 4 and 5); multiply and screen ignore source alpha, as in
 * Spine's own renderers. The tint is premultiplied for every mode (premultiplyTint).
 */
inline bool blendHasPremultipliedTwin(int slotBlend) {
    return slotBlend == 0 || slotBlend == 1;  // normal, additive
}

inline int blendForPage(int slotBlend, bool pagePremultiplied) {
    return pagePremultiplied && blendHasPremultipliedTwin(slotBlend) ? slotBlend + 4 : slotBlend;
}

/// Required for every slot on a premultiplied page, whatever its blend: gating it on
/// the blend code leaves multiply/screen slots fading wrong. Pass the flag
/// `blendForPage` got.
inline void premultiplyTint(float rgba[4], bool pagePremultiplied) {
    if (!pagePremultiplied) return;
    rgba[0] *= rgba[3];
    rgba[1] *= rgba[3];
    rgba[2] *= rgba[3];
}

// --- resources -------------------------------------------------------------

/** Returns null and fills `error` when the atlas or the skeleton data is unreadable. */
Skeleton* loadSkeleton(const void* skeletonData, int length,
                       const char* atlasText, int atlasLength,
                       bool binary, std::string& error);

int atlasPageCount(const Skeleton* skeleton);
const char* atlasPageName(const Skeleton* skeleton, int page);
void setAtlasPageTexture(Skeleton* skeleton, int page, uint32_t texture, int width, int height);

void setDefaultMix(Skeleton* skeleton, float seconds);
void setMixDuration(Skeleton* skeleton, const char* from, const char* to, float seconds);

// --- instances -------------------------------------------------------------

Instance* createInstance(Skeleton* skeleton);
/**
 * Track time, mixing, events, attachment and draw-order timelines onto the bones'
 * local transforms. A fifth of a pose; nothing that skips frames should skip this.
 */
void advanceAndApply(Instance* instance, float dt);

/**
 * World transforms and constraints: four fifths of a pose, and the part an unseen
 * frame can defer. `dt` is read only by stateful physics; see
 * {@link requiresContinuousWorldPose}.
 */
void materializeWorldPose(Instance* instance, float dt);

/** {@link advanceAndApply} then {@link materializeWorldPose}. */
void update(Instance* instance, float dt);

/**
 * True when the world pose carries state from the last one and may never be
 * deferred: IK, transform and path solve the current local pose; physics integrates.
 */
bool requiresContinuousWorldPose(const Skeleton* skeleton);

/** Negative if there is no such animation. */
float animationDuration(const Skeleton* skeleton, const char* animation);

/**
 * Setup pose with every track cleared: the one state a run is reproducible from.
 * `playAnimation` resets nothing, so unkeyed bones keep what the last pose left.
 */
void setToSetupPose(Instance* instance);

bool playAnimation(Instance* instance, const char* animation, bool loop, int track);
bool addAnimation(Instance* instance, const char* animation, bool loop, float delay, int track);
/** Null or empty restores the default skin. */
void setSkin(Instance* instance, const char* skin);
void setTrackAlpha(Instance* instance, int track, float alpha);

void setEventSink(EventSink sink);
void enableEvents(Instance* instance);

// --- queries ---------------------------------------------------------------

int animationCount(const Instance* instance);
const char* animationName(const Instance* instance, int index);
int skinCount(const Instance* instance);
const char* skinName(const Instance* instance, int index);

bool bonePosition(const Instance* instance, const char* bone, float* x, float* y);
bool boneRotation(const Instance* instance, const char* bone, float* degrees);

/** Skeleton order puts a parent before every child; boneParent is -1 for a root. */
int boneCount(const Instance* instance);
const char* boneName(const Instance* instance, int index);
int boneParent(const Instance* instance, int index);

/** Skeleton-space start, direction in degrees and length, constraints applied. */
bool bonePose(const Instance* instance, int index, float* x, float* y, float* degrees, float* length);
void bounds(const Instance* instance, float* x, float* y, float* width, float* height);

/**
 * The setup pose's extent from the data, without an instance. Animations reach
 * outside it; it serves to decide whether a pose is worth computing.
 */
bool skeletonBounds(const Skeleton* skeleton, float* x, float* y, float* width, float* height);

int constraintCount(const Instance* instance, ConstraintKind kind);
const char* constraintName(const Instance* instance, ConstraintKind kind, int index);
bool transformMix(const Instance* instance, const char* name, TransformMix* out);
bool setTransformMix(Instance* instance, const char* name, const TransformMix& mix);
bool pathMix(const Instance* instance, const char* name, PathMix* out);
bool setPathMix(Instance* instance, const char* name, const PathMix& mix);

// --- posing ----------------------------------------------------------------

bool setAttachment(Instance* instance, const char* slot, const char* attachment);
bool setIkTarget(Instance* instance, const char* constraint, float x, float y, float mix);
bool setSlotColor(Instance* instance, const char* slot, float r, float g, float b, float a);
bool setSkeletonColor(Instance* instance, float r, float g, float b, float a);

// --- geometry --------------------------------------------------------------

void render(Instance* instance, TriangleSink& sink, bool clipping);

/** Each stage includes the ones before it, so a step costs the difference of two runs. */
enum RenderStage {
    STAGE_SETUP = 0,       ///< The instance and the clipper; the loop does not run.
    STAGE_TRAVERSE = 1,    ///< Walk the draw order, resolving what each slot holds.
    STAGE_VERTICES = 2,    ///< …and compute world vertices and tint.
    STAGE_CLIP_START = 3,  ///< …and open each clip region: its polygon, made
                           ///< clockwise and decomposed into convex pieces.
    STAGE_CLIP = 4,        ///< …and cut the triangles against those pieces.
    STAGE_EMIT = 5,        ///< …and hand them to the sink. The full extraction.
};

struct ProbeCounts {
    std::uint32_t slots;
    std::uint32_t regionAttachments;
    std::uint32_t meshAttachments;
    std::uint32_t clipStarts;
    std::uint32_t clippedEmits;
    std::uint32_t verticesGenerated;
    std::uint32_t verticesEmitted;
    std::uint32_t indicesEmitted;
    std::uint32_t emits;
    /// One per region means convex; every extra piece re-runs the cut.
    std::uint32_t clipPolygons;
    std::uint32_t clipPolygonVertices;
    /// The cut runs one pass per edge, per piece, per triangle.
    std::uint32_t clipPolygonEdges;
    std::uint32_t clipInputTriangles;
    std::uint32_t clipOutputTriangles;
    /// Fast paths: bounds miss the region, or lie wholly inside a convex one.
    std::uint32_t clipBoundsRejects;
    std::uint32_t clipInsideAccepts;

    /// Counted in triangles, the unit a budget is charged in.
    std::uint32_t clipCandidateTriangles;
    std::uint32_t clipRejectedTriangles;
    std::uint32_t clipBypassedTriangles;
    /// Σ triangles × edges of the region each was charged against, accumulated per region.
    std::uint32_t clipEdgeWork;
    std::uint32_t clipInputVertices;
    std::uint32_t clipOutputVertices;
    /// Proving a polygon convex is linear; an ear clip is quadratic.
    std::uint32_t clipConvexBypasses;
    std::uint32_t clipDecompositions;
};

/** Benchmark only: the clipper's scratch array capacities. */
struct ClipStorage {
    std::uint32_t polygon;
    std::uint32_t output;
    std::uint32_t vertices;
    std::uint32_t uvs;
    std::uint32_t triangles;
    std::uint32_t scratch;
};

/** False where a backend has no clipper of its own to report on. */
bool clipStorage(ClipStorage* out);

/** Each depth is a prefix of the shipped `clipStart`; nothing later feeds anything earlier. */
enum ClipStartStage {
    CLIP_START_RESET = 0,        ///< The scratch sized for the polygon.
    CLIP_START_WORLD = 1,        ///< …and its world vertices computed.
    CLIP_START_WINDING = 2,      ///< …made clockwise.
    CLIP_START_TRIANGULATE = 3,  ///< …triangulated.
    CLIP_START_DECOMPOSE = 4,    ///< …decomposed into convex pieces.
    CLIP_START_PIECES = 5,       ///< …each piece wound and closed. spine ends here.
    CLIP_START_PUBLISH = 6,      ///< …and this module's bounds and edges captured.
};

struct ClipStartCounts {
    std::uint32_t rawVertices;
    std::uint32_t triangulationTriangles;
    std::uint32_t pieces;
    std::uint32_t effectiveEdges;
    std::uint32_t triangulatorScratch;
    float minX, minY, maxX, maxY;
};

/** Benchmark only. False without a clipping attachment or a staged open in the backend. */
bool clipStartStage(Instance* instance, int stage, ClipStartCounts* counts);

/** The whole walk with counters, for diagnostics. False where a backend has no counted walk. */
bool renderCounted(Instance* instance, TriangleSink& sink, bool clipping, ProbeCounts* counts);

/**
 * Benchmark only: {@link render} stopped at `stage`. False where a backend has no
 * instrumented walk (2.1, spine-cpp), so a measurement cannot report zeros.
 */
bool renderStage(Instance* instance, TriangleSink& sink, bool clipping,
                 int stage, ProbeCounts* counts);

/** Cumulative like the render stages, but these mutate. A short run is still a valid
 *  prefix: advancing does not read the skeleton, resolving reads only what applying wrote. */
enum PoseStage {
    POSE_SETUP = 0,    ///< The instance lookup; nothing advances.
    POSE_ADVANCE = 1,  ///< Advance the tracks: time, mixing, queued entries.
    POSE_APPLY = 2,    ///< …and evaluate their timelines onto the bones.
    POSE_WORLD = 3,    ///< …and resolve world transforms and constraints — a whole pose.
};

struct PoseCounts {
    std::uint32_t tracks;
    std::uint32_t entries;  ///< Track entries applied, `mixingFrom` chains included.
    std::uint32_t timelines;
    std::uint32_t bones;
    std::uint32_t ikConstraints;
    std::uint32_t transformConstraints;
    std::uint32_t pathConstraints;
    std::uint32_t physicsConstraints;
    std::uint32_t events;
};

/** Benchmark only: {@link update} stopped at `stage`. False where a backend has no instrumented pose. */
bool poseStage(Instance* instance, float dt, int stage, PoseCounts* counts);

/** 21 / 38 / 41 / 42 / 43, as `spine_runtimeVersion()` reports it. */
int version();

}  // namespace es::ES_SPINE_NS
