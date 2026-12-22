// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "./ResidentRecords.hpp"

#include "../../core/FrameProfiler.hpp"
#include "../../core/Revision.hpp"

#include <algorithm>
#include <cstring>

namespace esengine {

TextureDesc instanceRecordTexture(u32 rows) {
    TextureDesc desc;
    desc.width = MESH_INSTANCE_TEXTURE_WIDTH;
    desc.height = rows;
    desc.format = GfxPixelFormat::RGBA32F;
    // Fetched by index, never filtered: a value between two records belongs
    // to no object, and full floats are not filterable everywhere anyway.
    desc.minFilter = TextureFilter::Nearest;
    desc.magFilter = TextureFilter::Nearest;
    desc.wrapS = TextureWrap::ClampToEdge;
    desc.wrapT = TextureWrap::ClampToEdge;
    desc.mipmaps = false;
    return desc;
}

void ResidentRecords::shutdown() {
    if (texture_ != TextureHandle::Invalid) device_.deleteTexture(texture_);
    texture_ = TextureHandle::Invalid;
    texture_rows_ = 0;
    mirror_.clear();
    pending_.clear();
    pending_first_ = ~0u;
    pending_last_ = 0;
    // Spans still held belong to the ground they were taken from, which nothing hands out from again.
    ground_ = std::make_shared<Ground>();
    on_.clear();
}

void ResidentRecords::beginFrame() {
    ++frame_;
    written_ = 0;
    ES_PROFILE_COUNTER("render.resident.rows", 0);
    for (const auto& [first, count] : ground_->returned) ground_->free.give(first, count);
    ground_->returned.clear();
}

bool ResidentRecords::reserve(u32 records) {
    const u32 wanted = (records + GRAIN - 1) / GRAIN * GRAIN;
    while (!ground_->free.fits(wanted)) {
        const u32 rows = static_cast<u32>(mirror_.size() / ROW_BYTES);
        if (rows >= MAX_ROWS) return false;
        const u32 grown = std::min(std::max(rows * 2, FIRST_ROWS), MAX_ROWS);
        mirror_.resize(static_cast<usize>(grown) * ROW_BYTES);
        pending_.resize(grown);
        ground_->free.give(rows * ROW_RECORDS, (grown - rows) * ROW_RECORDS);
    }
    return true;
}

ResidentRecords::Lease ResidentRecords::take(const void* data, u32 bytes, u32 spare) {
    if (bytes == 0) return nullptr;
    const u32 records = (bytes + MESH_INSTANCE_STRIDE - 1) / MESH_INSTANCE_STRIDE;
    const u32 count = (records + GRAIN - 1) / GRAIN * GRAIN;
    u32 first = 0;
    if (!reserve(count + spare) || !ground_->free.take(count, first)) return nullptr;
    u8* dst = mirror_.data() + static_cast<usize>(first) * MESH_INSTANCE_STRIDE;
    std::memcpy(dst, data, bytes);
    std::memset(dst + bytes, 0, static_cast<usize>(records) * MESH_INSTANCE_STRIDE - bytes);
    markPending(first, records);
    return std::make_shared<const Span>(ground_, first, count, nextRevision());
}

void ResidentRecords::markPending(u32 firstRecord, u32 records) {
    u32 at = firstRecord;
    const u32 end = firstRecord + records;
    while (at < end) {
        const u32 row = at / ROW_RECORDS;
        const u32 stop = std::min(end, (row + 1) * ROW_RECORDS);
        const u32 from = (at - row * ROW_RECORDS) * MESH_INSTANCE_TEXELS;
        const u32 to = (stop - row * ROW_RECORDS) * MESH_INSTANCE_TEXELS;
        Pending& pending = pending_[row];
        pending = pending.to == 0 ? Pending{from, to} : Pending{std::min(pending.from, from), std::max(pending.to, to)};
        pending_first_ = std::min(pending_first_, row);
        pending_last_ = std::max(pending_last_, row + 1);
        at = stop;
    }
}

void ResidentRecords::upload() {
    const u32 rows = static_cast<u32>(mirror_.size() / ROW_BYTES);
    if (rows == 0) return;
    const auto settled = [&] {
        for (u32 row = pending_first_; row < pending_last_; ++row) pending_[row] = {};
        pending_first_ = ~0u;
        pending_last_ = 0;
    };
    if (rows > texture_rows_) {
        // Passes already recorded this frame hold the old texture; the ones after them bind the new one, which has all of it.
        if (texture_ != TextureHandle::Invalid) device_.deleteTexture(texture_);
        texture_ = device_.createTexture(instanceRecordTexture(rows), GfxContent::transient(), mirror_.data());
        texture_rows_ = texture_ == TextureHandle::Invalid ? 0 : rows;
        if (texture_rows_ == 0) return;
        on_.takeSource(device_.deviceSource());
        settled();
        written_ += rows;
        ES_PROFILE_COUNTER("render.resident.rows", written_);
        return;
    }
    if (!device_.isDeviceUsable()) return;
    if (!on_.current()) {
        std::fill(pending_.begin(), pending_.end(), Pending{0, MESH_INSTANCE_TEXTURE_WIDTH});
        pending_first_ = 0;
        pending_last_ = rows;
        on_.takeSource(device_.deviceSource());
    }
    if (pending_first_ >= pending_last_) return;
    const auto whole = [&](u32 row) {
        return pending_[row].from == 0 && pending_[row].to == MESH_INSTANCE_TEXTURE_WIDTH;
    };
    for (u32 row = pending_first_; row < pending_last_;) {
        const Pending pending = pending_[row];
        if (pending.to == 0) { ++row; continue; }
        u32 height = 1;
        while (whole(row) && row + height < pending_last_ && whole(row + height)) ++height;
        device_.updateTexture(texture_, static_cast<i32>(pending.from), static_cast<i32>(row), pending.to - pending.from, height,
                              mirror_.data() + static_cast<usize>(row) * ROW_BYTES + static_cast<usize>(pending.from) * 16, false);
        written_ += height;
        row += height;
    }
    settled();
    ES_PROFILE_COUNTER("render.resident.rows", written_);
}

}  // namespace esengine
