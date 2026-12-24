// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ResidentRecords.hpp
 * @brief   Per-instance records that stay in video memory between frames.
 *
 * @details The transient pool writes a record for every instance of every frame. What does not move needs its record written
 *          once: it is taken here, and every pass of every later frame draws it from where it lies. One texture, laid out as the
 *          pool's own record texture is, so a draw reads one or the other through the same shader.
 *
 *          What is taken is never written again. A change takes another span and lets the old one go, so a draw list that is kept
 *          (a shadow map that did not change) still draws what it was built with, and a span's serial says what it holds.
 *
 *          A span let go is not handed out before the next beginFrame: a device that queues texture writes ahead of the frame's
 *          passes would otherwise show a pass recorded earlier in the frame what was written for a later one.
 */
#pragma once

#include "../../core/Derived.hpp"
#include "../../core/FreeRanges.hpp"
#include "../../core/Types.hpp"
#include "./GfxDevice.hpp"

#include <memory>
#include <utility>
#include <vector>

namespace esengine {

/** The texture instance records live in, @p rows of MESH_INSTANCE_TEXTURE_WIDTH texels: fetched by index and never filtered. */
TextureDesc instanceRecordTexture(u32 rows);

class ResidentRecords {
    /// Shared with the spans, so that one outliving the table has somewhere to go back to.
    struct Ground {
        FreeRanges free;
        std::vector<std::pair<u32, u32>> returned;
    };

public:
    /// Spans are taken in whole grains of this many records (2 KB), so that ones of near sizes fit where others were.
    static constexpr u32 GRAIN = 16;

    /** Records side by side that are this holder's until every copy of its lease is gone. */
    class Span {
    public:
        Span(std::shared_ptr<Ground> ground, u32 first, u32 count, u64 serial)
            : first(first), serial(serial), ground_(std::move(ground)), count_(count) {}
        ~Span() { ground_->returned.emplace_back(first, count_); }
        Span(const Span&) = delete;
        Span& operator=(const Span&) = delete;

        /// The first record's place in the table.
        const u32 first;
        /// Names these bytes and no others, ever.
        const u64 serial;

    private:
        friend class ResidentRecords;
        std::shared_ptr<Ground> ground_;
        u32 count_;
    };
    using Lease = std::shared_ptr<const Span>;

    explicit ResidentRecords(GfxDevice& device) : device_(device) {}
    ~ResidentRecords() { shutdown(); }
    ResidentRecords(const ResidentRecords&) = delete;
    ResidentRecords& operator=(const ResidentRecords&) = delete;

    void shutdown();
    /** Spans let go before now may be handed out again. */
    void beginFrame();
    /** How many records the table is large enough for: every span of it lies below. It never shrinks. */
    u32 capacity() const { return static_cast<u32>(mirror_.size() / MESH_INSTANCE_STRIDE); }
    /** Counts beginFrame. */
    u32 frame() const { return frame_; }

    /** The records a span of @p bytes takes up: several spans fit where as many records as their rooms add up to do. */
    static constexpr u32 roomFor(usize bytes) {
        const u32 records = static_cast<u32>((bytes + MESH_INSTANCE_STRIDE - 1) / MESH_INSTANCE_STRIDE);
        return (records + GRAIN - 1) / GRAIN * GRAIN;
    }
    /** Whether @p records more fit, making the table larger if it may still grow. */
    bool reserve(u32 records);
    /**
     * @brief Copies @p bytes of records into a span of their own; the part of the last record not given is zero.
     * @param spare Records that must still fit afterwards: what a caller that can do without leaves to one that cannot.
     * @return Null where the table is full.
     */
    Lease take(const void* data, u32 bytes, u32 spare = 0);
    /** Whether @p span is one of this table's as it stands: one from before a shutdown names nothing in it. */
    bool holds(const Lease& span) const { return span && span->ground_ == ground_; }
    /** The bytes of record @p index on, to the end of the span it is in. */
    const u8* record(u32 index) const { return mirror_.data() + static_cast<usize>(index) * MESH_INSTANCE_STRIDE; }

    /** Writes to the device what was taken since the last call, or everything after the device was lost. */
    void upload();
    TextureHandle texture() const { return texture_; }

private:
    static constexpr u32 ROW_BYTES = MESH_INSTANCE_TEXTURE_WIDTH * 16;
    static constexpr u32 ROW_RECORDS = MESH_INSTANCE_TEXTURE_WIDTH / MESH_INSTANCE_TEXELS;
    static constexpr u32 FIRST_ROWS = 16;
    static constexpr u32 MAX_ROWS = MESH_INSTANCE_MAX_RECORDS / ROW_RECORDS;
    static_assert(ROW_RECORDS % GRAIN == 0);

    /// The texels of a row not written to the device yet.
    struct Pending {
        u32 from = 0;
        u32 to = 0;
    };
    void markPending(u32 firstRecord, u32 records);

    GfxDevice& device_;
    std::shared_ptr<Ground> ground_ = std::make_shared<Ground>();
    std::vector<u8> mirror_;
    std::vector<Pending> pending_;
    u32 pending_first_ = ~0u;
    u32 pending_last_ = 0;
    TextureHandle texture_ = TextureHandle::Invalid;
    u32 texture_rows_ = 0;
    Stamp on_;  ///< the device the texture holds the mirror's bytes on
    u32 frame_ = 0;
    u32 written_ = 0;  ///< rows written this frame, whole or in part
};

}  // namespace esengine
