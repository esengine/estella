// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PlacementCull.hpp
 * @brief   Instances chosen by compute: which of them a view sees and at what level, written as mesh records and indirect draws without
 *          the CPU looking at one.
 * @details A set is what a MeshInstances places, or a block of meshes at rest (RestingPieces). The records of the first live here
 *          (PlacementCull) and are sent again only when they change; those of the second are read from the resident table, where they lie
 *          already. A PlacementSchedule is what one
 *          pass, or a few that share a record pool, asks of them: a camera, or every cascade of a sun at once. Its views schedule the
 *          sets they may see; the draw lists merge their draws as they merge any others; three dispatches a page of records then mark
 *          the instances that pass, count them, and copy their records, in the sets' own order, to where the vertex stage reads them.
 *          WebGL2 has no compute and chooses on the CPU (MeshPlugin's selectKeptPlacements and restingRanges); the two make the same
 *          tests and must be changed together.
 */
#pragma once

#include "../../core/Derived.hpp"
#include "../../core/Types.hpp"
#include "../../math/Math.hpp"
#include "../rhi/GfxEnums.hpp"
#include "Frustum.hpp"

#include <array>
#include <optional>
#include <span>
#include <unordered_map>
#include <vector>

namespace esengine {

class DrawList;
class GfxDevice;
class OcclusionView;
class ResidentRecords;

/** @brief Where one instance is, as the kernel reads it. */
struct PlacementBounds {
    glm::vec4 centreRadius{0.0f};
    glm::vec4 half{0.0f};
    /// The instance's own origin: what a level's distance, and a band's, is measured to.
    glm::vec4 at{0.0f};
};
static_assert(sizeof(PlacementBounds) == 48, "PlacementBounds is read by the WGSL of PlacementCull.cpp");

/** @brief One set of instances as a view asks for it. */
struct PlacementCullSet {
    static constexpr u32 kNoSlot = ~0u;
    /// Names the set for as long as it lives, and what its records are now: a new version is uploaded again.
    u64 key = 0;
    u64 version = 0;
    u32 count = 0;
    /// `count` mesh records, MESH_INSTANCE_STRIDE bytes each; null where they lie in the resident table.
    const u8* records = nullptr;
    /// With no `records`: the span of the table they are, by where it starts. Its serial is the version.
    u32 resident = 0;
    /// ecs::MeshInstances' own fields. A level with no mesh has an infinite distance.
    f32 lod1Distance = 0.0f;
    f32 lod2Distance = 0.0f;
    f32 drawDistance = 0.0f;
    f32 minDistance = 0.0f;
    f32 fadeShare = 0.0f;
    /// How far from the eye an instance still casts; 0 for a view that is not a shadow's, and for a set that casts wherever it is drawn.
    f32 shadowDistance = 0.0f;
    u8 distanceRange = 0;
    /// Whether it is drawn with a depth test, so that what stands nearer hides it.
    bool depthTested = false;
    /// The draw list's slot of each level's draw (DrawList::addGpuInstances); kNoSlot for a level this view cannot see.
    std::array<u32, 3> slots{kNoSlot, kNoSlot, kNoSlot};
};

/** @brief What one view asks of an instance: what a RenderCollectContext says of it, for the kernels. */
struct PlacementView {
    Frustum frustum;
    /// None (an orthographic camera): no distance is measured.
    std::optional<glm::vec3> eye;
    /// What the view is blocked by already, read while the view is added; null or empty where nothing is asked of that.
    const OcclusionView* occlusion = nullptr;
    /// A sun's map only, as RenderCollectContext::shadowReceivers and what stands beside it there.
    const Frustum* receivers = nullptr;
    glm::vec3 ray{0.0f, -1.0f, 0.0f};
    f32 floor = 0.0f;
    f32 reachCap = 0.0f;
    f32 blur = 0.0f;
};

/** @brief What the draws of a schedule came to, answered by the GPU a few frames late. */
struct PlacementCullDrawn {
    u64 instances = 0;
    u64 triangles = 0;
};

/** @brief The sets' records on the GPU, and the kernels that choose among them. */
class PlacementCull {
public:
    PlacementCull(GfxDevice& device, const ResidentRecords& table);
    ~PlacementCull();
    PlacementCull(const PlacementCull&) = delete;
    PlacementCull& operator=(const PlacementCull&) = delete;

    /** Opens a frame. Records nothing has asked for in a while are released. */
    void beginFrame(u64 frame);

    /** Whether the device computes and draws indirectly, and the kernels compiled. */
    bool available();

    u64 bytesUsed() const;

private:
    friend class PlacementSchedule;

    /// The page whose records are the resident table's, each at the place it has there: only the bounds are a buffer of its own.
    static constexpr u32 kTablePage = 0;
    struct Page {
        BufferHandle records = BufferHandle::Invalid;
        BufferHandle bounds = BufferHandle::Invalid;
        u32 capacity = 0;
        u32 used = 0;
        /// Runs of free instances, in order and never touching.
        std::vector<glm::uvec2> free;
    };
    struct Entry {
        u64 version = 0;
        u32 page = 0;
        u32 first = 0;
        u32 count = 0;
        u64 lastFrame = 0;
    };

    Entry* resident(const PlacementCullSet& set);
    /// The entry of a span of the resident table, with room for its bounds.
    Entry* tabled(const PlacementCullSet& set);
    bool place(Entry& entry, u32 count);
    void vacate(Entry& entry);
    void store(Entry& entry, const PlacementCullSet& set);
    void releaseUnused(u64 idleFrames);
    /// Forgets what the pages held where the device was rebuilt under them.
    void followDevice();
    bool compile();

    GfxDevice& device_;
    const ResidentRecords& table_;
    bool failed_ = false;
    ComputeHandle mark_ = ComputeHandle::Invalid;
    ComputeHandle count_ = ComputeHandle::Invalid;
    ComputeHandle place_ = ComputeHandle::Invalid;
    ComputeHandle place_tabled_ = ComputeHandle::Invalid;

    std::vector<Page> pages_;
    std::unordered_map<u64, Entry> entries_;
    /// By the grain of the table a span starts at, and the bounds of every record in it: what a larger or a lost buffer is filled from.
    std::vector<Entry> table_entries_;
    std::vector<PlacementBounds> table_bounds_;
    u64 table_frame_ = 0;
    /// The device the pages' contents were written on.
    Stamp stored_on_;
    std::vector<PlacementBounds> bounds_scratch_;
    u64 frame_ = 0;
};

/** @brief The views whose instances are chosen together: scheduled by one collect or several, answered by one run of the kernels. */
class PlacementSchedule {
public:
    explicit PlacementSchedule(PlacementCull& sets);
    ~PlacementSchedule();
    PlacementSchedule(const PlacementSchedule&) = delete;
    PlacementSchedule& operator=(const PlacementSchedule&) = delete;

    /** Whether open() with these would leave the choice to the kernels. */
    bool wouldChoose(u64 asker, u32 minimum);

    /**
     * @brief Opens a schedule, dropping the last one. Each of its views is then opened with addView() and collected.
     * @param asker Whose schedule it is, a camera's id: the counts of one say nothing about another's.
     * @param minimum How many instances the asker has to have had to choose among, when last collected, for the kernels to choose here:
     *                what they cost is mostly the same for few as for many. 0 leaves every view to the CPU.
     */
    void open(u64 asker, u32 minimum);
    void addView(const PlacementView& view);
    /** Closes the collects that open() opened. */
    void close() { askers_[asker_].seen = seen_; }

    /** Counts a set the view chooses among, whoever chooses, and says whether it is to be scheduled. */
    bool takes(u32 count) {
        seen_ += count;
        return choosing_;
    }

    /**
     * @brief Sets records aside for a set's draws, or says there is no room for them.
     * @details Most of them are never drawn, so they are counted apart from the CPU's own: a field that fills the one would have
     *          instances of the other dropped.
     */
    bool reserve(u64 records) {
        if (reserved_ + records > MESH_INSTANCE_MAX_RECORDS) return false;
        reserved_ += static_cast<u32>(records);
        return true;
    }

    /**
     * @brief Makes sure a set's records are on the GPU and gives it a row in the view added last; false where they do not fit.
     * @param bounds Fills `count` bounds; asked for only when the records are sent.
     */
    template <typename Bounds>
    bool schedule(const PlacementCullSet& set, Bounds&& bounds) {
        PlacementCull::Entry* entry = set.records ? sets_.resident(set) : sets_.tabled(set);
        if (!entry) return false;
        if (entry->version != set.version) {
            sets_.bounds_scratch_.resize(set.count);
            bounds(std::span<PlacementBounds>(sets_.bounds_scratch_));
            sets_.store(*entry, set);
        }
        add(*entry, set);
        return true;
    }

    /** Lays out the finalized lists' merged draws, a list a view: what each reads, and where its records go. */
    void resolve(std::span<const DrawList> lists);

    /** Whether what resolve() laid out is still to be chosen: neither run nor found standing. */
    bool owed() const { return owed_; }

    /** What the draws of @p view hold, as one number: all the kernels read to choose it. An eye nothing is measured from is left out.
     *  Asked while the schedule is owed. */
    u64 contentOf(u32 view) const;

    /**
     * @brief Whether run() has anything to do for the resolved lists. Where the last run's answer still stands, @p lists are pointed at it.
     * @details Asked before a pass is declared for the kernels: one that then dispatched nothing would leave its GPU time never answered.
     * @param records The texture the draws read their records from.
     * @param kept The draws' part of @p records holds what the last run wrote there.
     */
    bool needsRun(std::span<DrawList> lists, TextureHandle records, bool kept);

    /** Dispatches the kernels needsRun() asked for and points @p lists at the draws' arguments; false where they are left with none.
     *  Outside a render pass. */
    bool run(std::span<DrawList> lists);

    /** @p asker asks no more. */
    void forget(u64 asker) { askers_.erase(asker); }

    /** What @p asker last drew, or null before the GPU has answered for it or while the CPU chooses. */
    const PlacementCullDrawn* drawn(u64 asker) const;
    /** Takes the GPU's answer, if it has come, and asks for what is still to be asked. Outside a render pass: a frame's beginning. */
    void poll();

    u32 sets() const { return static_cast<u32>(rows_.size()); }
    u32 instances() const { return instances_; }
    u32 reserved() const { return reserved_; }
    u32 dispatches() const { return dispatches_; }

private:
    // The kernel's own structs, in the order it declares them.
    struct SetRow {
        glm::vec4 distances{0.0f};
        f32 fadeShare = 0.0f;
        f32 shadowDistance = 0.0f;
        /// The distance range, and past it whether what stands nearer hides the set.
        u32 band = 0;
        u32 view = 0;
        /// Each level's first segment, and nothing in the last.
        glm::uvec4 segments{0u};
    };
    struct ViewRow {
        glm::vec4 planes[Frustum::kPlaneCount];
        glm::vec4 eye;
        glm::vec4 receivers[Frustum::kPlaneCount];
        /// The way the light travels, and the height its shadows reach down to.
        glm::vec4 ray;
        /// How far they are followed at most, whether anything is asked of them at all, and how wide their edges are.
        glm::vec4 reach;
        glm::mat4 project;
        /// What the view is blocked by: texels a side (0: nothing), levels, where a logarithmic depth begins, and the first of its cells.
        glm::vec4 grid;
    };
    /// The chunks of one page together: a dispatch binds one page's records.
    struct PageRun {
        u32 page = 0;
        u32 firstChunk = 0;
        u32 count = 0;
        bool operator==(const PageRun&) const = default;
    };
    /// Everything a run reads besides the pages, and the versions of what it reads there. Two alike write the same.
    struct Input {
        TextureHandle records = TextureHandle::Invalid;
        std::vector<PageRun> runs;
        std::vector<ViewRow> views;
        std::vector<f32> cells;
        std::vector<SetRow> sets;
        std::vector<u64> versions;
        std::vector<glm::uvec4> chunks;
        std::vector<glm::uvec4> buckets;
        std::vector<u32> args;
    };
    struct Asker {
        PlacementCullDrawn drawn;
        bool answered = false;
        u32 seen = 0;
    };
    struct Row {
        u64 key = 0;
        u32 page = 0;
        u32 first = 0;
        u32 count = 0;
        std::array<u32, 3> slots{};
    };
    struct ViewSpan {
        u32 firstRow = 0;
        u32 firstSlot = 0;
        /// Whether any of its sets measures a distance from the eye.
        bool measures = false;
    };

    void add(const PlacementCull::Entry& entry, const PlacementCullSet& set);
    /// Asks for the arguments the last run left, unless an answer is still on its way.
    void ask();
    /// Grows a buffer to hold @p bytes and writes them; false when the device refused it.
    bool write(BufferHandle& buffer, u32& capacity, GfxBufferUsage usage, const void* data, u32 bytes);

    PlacementCull& sets_;
    GfxDevice& device_;
    bool choosing_ = false;
    bool owed_ = false;
    /// Instances of this schedule's sets, whether scheduled or not.
    u32 seen_ = 0;
    u32 reserved_ = 0;

    u64 asker_ = 0;
    std::vector<ViewSpan> spans_;
    std::vector<Row> rows_;
    Input input_;
    /// What the buffers and the record rows hold the answer to, while ran_ is current.
    Input last_;
    Stamp ran_;
    /// By slot, each view's after the last one's: the row and level it is.
    std::vector<u32> slot_rows_;
    std::vector<std::vector<u32>> page_rows_;
    std::vector<u8> run_blocks_;
    u32 segments_ = 0;
    u32 instances_ = 0;
    u32 dispatches_ = 0;

    BufferHandle run_buffer_ = BufferHandle::Invalid;
    BufferHandle view_buffer_ = BufferHandle::Invalid;
    BufferHandle cell_buffer_ = BufferHandle::Invalid;
    BufferHandle set_buffer_ = BufferHandle::Invalid;
    BufferHandle chunk_buffer_ = BufferHandle::Invalid;
    BufferHandle bucket_buffer_ = BufferHandle::Invalid;
    BufferHandle segment_buffer_ = BufferHandle::Invalid;
    BufferHandle args_buffer_ = BufferHandle::Invalid;
    u32 run_capacity_ = 0, view_capacity_ = 0, cell_capacity_ = 0, set_capacity_ = 0, chunk_capacity_ = 0, bucket_capacity_ = 0, segment_capacity_ = 0,
        args_capacity_ = 0;

    ReadbackHandle answer_ = ReadbackHandle::Invalid;
    u64 answer_asker_ = 0;
    /// Whose the last run was, and whether its own arguments were asked for: one that ran while an answer was on its way asks later.
    u64 ran_for_ = 0;
    bool asked_ = false;
    std::vector<u32> answer_args_;
    std::unordered_map<u64, Asker> askers_;
};

}  // namespace esengine
