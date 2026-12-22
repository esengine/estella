// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PlacementCull.hpp
 * @brief   Placed instances (MeshInstances) chosen by compute: which of them a view sees and at what level, written as mesh records and
 *          indirect draws without the CPU looking at one.
 * @details The records of a set live on the GPU and are sent again only when they change. A view schedules the sets it may see; the
 *          draw list merges their draws as it merges any others; three dispatches a page of records then mark the instances that pass,
 *          count them, and copy their records, in the sets' own order, to where the vertex stage reads them. WebGL2 has no compute
 *          and chooses on the CPU (MeshPlugin's selectKeptPlacements); the two make the same tests and must be changed together.
 */
#pragma once

#include "../../core/Derived.hpp"
#include "../../core/Types.hpp"
#include "../../math/Math.hpp"
#include "../rhi/GfxEnums.hpp"
#include "Frustum.hpp"

#include <array>
#include <span>
#include <unordered_map>
#include <vector>

namespace esengine {

class DrawList;
class GfxDevice;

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
    /// `count` mesh records, MESH_INSTANCE_STRIDE bytes each.
    const u8* records = nullptr;
    /// ecs::MeshInstances' own fields. A level with no mesh has an infinite distance.
    f32 lod1Distance = 0.0f;
    f32 lod2Distance = 0.0f;
    f32 drawDistance = 0.0f;
    f32 minDistance = 0.0f;
    f32 fadeShare = 0.0f;
    u8 distanceRange = 0;
    /// The draw list's slot of each level's draw (DrawList::addGpuInstances); kNoSlot for a level this view cannot see.
    std::array<u32, 3> slots{kNoSlot, kNoSlot, kNoSlot};
};

/** @brief What the draws of a view came to, answered by the GPU a few frames late. */
struct PlacementCullDrawn {
    u64 instances = 0;
    u64 triangles = 0;
};

class PlacementCull {
public:
    explicit PlacementCull(GfxDevice& device);
    ~PlacementCull();
    PlacementCull(const PlacementCull&) = delete;
    PlacementCull& operator=(const PlacementCull&) = delete;

    /** Opens a frame. Records no view has asked for in a while are released. */
    void beginFrame(u64 frame);

    /**
     * @brief Opens a view's schedule, dropping the last one's. No eye (an orthographic view) measures no distance.
     * @param minimum How many instances the view has to have had to choose among, when last collected, for the kernels to choose here:
     *                what they cost is mostly the same for few as for many. 0 leaves every view to the CPU.
     */
    void beginView(u64 view, const Frustum& frustum, const glm::vec3* eye, u32 minimum);

    /** Closes the collect that beginView() opened. */
    void endView() { views_[view_].seen = seen_; }

    /** Counts a set the view chooses among, whoever chooses, and says whether it is to be scheduled. */
    bool takes(u32 count) {
        seen_ += count;
        return choosing_;
    }

    /**
     * @brief Makes sure a set's records are on the GPU and returns its row in this view, or nothing where they do not fit.
     * @param bounds Fills `count` bounds; asked for only when the records are sent.
     */
    template <typename Bounds>
    bool schedule(const PlacementCullSet& set, Bounds&& bounds) {
        Entry* entry = resident(set);
        if (!entry) return false;
        if (entry->version != set.version) {
            bounds_scratch_.resize(set.count);
            bounds(std::span<PlacementBounds>(bounds_scratch_));
            store(*entry, set);
        }
        add(*entry, set);
        return true;
    }

    /** Whether this view scheduled anything. */
    bool hasWork() const { return !rows_.empty(); }

    /** Lays out the finalized list's merged draws: what each reads, and where its records go. */
    void resolve(const DrawList& list);

    /**
     * @brief Whether run() has anything to do for the resolved list. Where the last run's answer still stands, @p list is pointed at it.
     * @details Asked before a pass is declared for the kernels: one that then dispatched nothing would leave its GPU time never answered.
     * @param records The texture the draws read their records from.
     * @param kept The draws' part of @p records holds what the last run wrote there.
     */
    bool needsRun(DrawList& list, TextureHandle records, bool kept);

    /** Dispatches the kernels needsRun() asked for and points @p list at the draws' arguments. Outside a render pass. */
    void run(DrawList& list);

    /** What @p view last drew, or null before the GPU has answered for it or while the CPU chooses. */
    const PlacementCullDrawn* drawn(u64 view) const;

    u32 setsThisView() const { return static_cast<u32>(rows_.size()); }
    u32 instancesThisView() const { return instances_; }
    u32 drawsThisView() const { return static_cast<u32>(input_.buckets.size()); }
    u32 dispatchesThisView() const { return dispatches_; }
    u64 bytesUsed() const;

private:
    struct Page {
        BufferHandle records = BufferHandle::Invalid;
        BufferHandle bounds = BufferHandle::Invalid;
        u32 capacity = 0;
        u32 used = 0;
        /// Runs of free instances, in order and never touching.
        std::vector<glm::uvec2> free;
        /// The rows of this view whose records are here.
        std::vector<u32> rows;
    };
    struct Entry {
        u64 version = 0;
        u32 page = 0;
        u32 first = 0;
        u32 count = 0;
        u64 lastFrame = 0;
    };
    // The kernel's own structs, in the order it declares them.
    struct SetRow {
        glm::vec4 distances{0.0f};
        glm::vec4 fade{0.0f};
        glm::uvec4 segments{0u};
    };
    struct ViewBlock {
        glm::vec4 planes[Frustum::kPlaneCount];
        glm::vec4 eye;
        glm::uvec4 info;
    };
    /// The chunks of one page together: a dispatch binds one page's records.
    struct PageRun {
        u32 page = 0;
        u32 firstChunk = 0;
        u32 count = 0;
        bool operator==(const PageRun&) const = default;
    };
    /// Everything a run reads besides the pages. Two alike, with nothing stored between them, write the same.
    struct Input {
        u64 view = 0;
        TextureHandle records = TextureHandle::Invalid;
        std::vector<PageRun> runs;
        std::vector<u8> views;
        std::vector<SetRow> sets;
        std::vector<glm::uvec4> chunks;
        std::vector<glm::uvec4> buckets;
        std::vector<u32> args;
    };
    struct View {
        PlacementCullDrawn drawn;
        bool answered = false;
        u32 seen = 0;
    };
    struct Row {
        u32 page = 0;
        u32 first = 0;
        u32 count = 0;
        std::array<u32, 3> slots{};
    };

    Entry* resident(const PlacementCullSet& set);
    bool place(Entry& entry, u32 count);
    void vacate(Entry& entry);
    void store(Entry& entry, const PlacementCullSet& set);
    void add(Entry& entry, const PlacementCullSet& set);
    void releaseUnused(u64 idleFrames);
    /** Whether the device computes and draws indirectly, and the kernels compiled. */
    bool available();
    bool compile();
    void pollAnswer();
    /// Asks for the arguments the last run left, unless an answer is still on its way.
    void ask();
    /// Grows a buffer to hold @p bytes and writes them; false when the device refused it.
    bool write(BufferHandle& buffer, u32& capacity, GfxBufferUsage usage, const void* data, u32 bytes);

    GfxDevice& device_;
    bool choosing_ = false;
    bool failed_ = false;
    /// Instances of this view's sets, whether scheduled or not.
    u32 seen_ = 0;
    ComputeHandle mark_ = ComputeHandle::Invalid;
    ComputeHandle count_ = ComputeHandle::Invalid;
    ComputeHandle place_ = ComputeHandle::Invalid;

    std::vector<Page> pages_;
    std::unordered_map<u64, Entry> entries_;
    /// The device the pages' contents were written on.
    Stamp stored_on_;
    std::vector<PlacementBounds> bounds_scratch_;

    u64 frame_ = 0;
    u64 view_ = 0;
    ViewBlock block_{};
    std::vector<Row> rows_;
    Input input_;
    /// What the buffers and the record rows hold the answer to, while ran_.
    Input last_;
    bool ran_ = false;
    std::vector<u32> slot_rows_;
    u32 segments_ = 0;
    u32 instances_ = 0;
    u32 dispatches_ = 0;

    BufferHandle view_buffer_ = BufferHandle::Invalid;
    BufferHandle set_buffer_ = BufferHandle::Invalid;
    BufferHandle chunk_buffer_ = BufferHandle::Invalid;
    BufferHandle bucket_buffer_ = BufferHandle::Invalid;
    BufferHandle segment_buffer_ = BufferHandle::Invalid;
    BufferHandle args_buffer_ = BufferHandle::Invalid;
    u32 view_capacity_ = 0, set_capacity_ = 0, chunk_capacity_ = 0, bucket_capacity_ = 0, segment_capacity_ = 0, args_capacity_ = 0;

    ReadbackHandle answer_ = ReadbackHandle::Invalid;
    u64 answer_view_ = 0;
    /// Whether the last run's own arguments were asked for: one that ran while an answer was on its way asks later.
    bool asked_ = false;
    std::vector<u32> answer_args_;
    std::unordered_map<u64, View> views_;
};

}  // namespace esengine
