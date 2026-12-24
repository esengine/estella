// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TexelMirror.hpp
 * @brief   A table of texels kept on the CPU: ranges handed out, texels written, and which rows changed since the GPU copy was made.
 * @details The owner (a simulation of one world) writes and knows nothing of a device; the renderer keeps the copy (TexelTables).
 */
#pragma once

#include "FreeRanges.hpp"
#include "Revision.hpp"
#include "Types.hpp"

#include <glm/glm.hpp>

#include <algorithm>
#include <vector>

namespace esengine {

class TexelMirror {
public:
    static constexpr u32 WIDTH = 2048;
    /// 4M texels, 64 MB: what every device takes a texture of, and what a float still counts exactly.
    static constexpr u32 MAX_ROWS = 2048;

    /** @p texels side by side; false when the table is as large as it may be and none of its gaps fits them. */
    bool take(u32 texels, u32& at) {
        if (texels == 0) return false;
        while (!free_.take(texels, at)) {
            const u32 rows = this->rows();
            if (rows >= MAX_ROWS) return false;
            const u32 grown = std::min(std::max(rows * 2, 8u), MAX_ROWS);
            texels_.resize(static_cast<usize>(grown) * WIDTH, glm::vec4(0.0f));
            pending_.resize(grown);
            free_.give(rows * WIDTH, (grown - rows) * WIDTH);
        }
        return true;
    }

    void give(u32 at, u32 texels) { free_.give(at, texels); }

    void write(u32 at, const glm::vec4* data, u32 count) {
        std::copy_n(data, count, texels_.begin() + at);
        revision_ = nextRevision();
        for (const u32 end = at + count; at < end;) {
            const u32 row = at / WIDTH, from = at % WIDTH;
            const u32 stop = std::min(end, (row + 1) * WIDTH);
            Span& span = pending_[row];
            const Span wrote{from, stop - row * WIDTH};
            span = span.to == 0 ? wrote : Span{std::min(span.from, wrote.from), std::max(span.to, wrote.to)};
            first_ = std::min(first_, row);
            last_ = std::max(last_, row + 1);
            at = stop;
        }
    }

    const glm::vec4* data() const { return texels_.data(); }
    u32 rows() const { return static_cast<u32>(texels_.size() / WIDTH); }
    /// Moves with every write; no two tables ever have the same one.
    u64 revision() const { return revision_; }

    /**
     * @brief Calls @p send(firstRow, rows, fromTexel, toTexel) for what was written since the last time, and forgets it.
     * @details Rows next to each other go whole and in one piece: a call costs more than the texels between two writes.
     */
    template <typename Send>
    void drain(Send&& send) {
        for (u32 row = first_; row < last_;) {
            const Span span = pending_[row];
            if (span.to == 0) { ++row; continue; }
            u32 count = 1;
            while (row + count < last_ && pending_[row + count].to != 0) ++count;
            if (count == 1) send(row, 1u, span.from, span.to);
            else send(row, count, 0u, WIDTH);
            row += count;
        }
        forget();
    }

    /** What was written is on the GPU already, in a copy made whole. */
    void forget() {
        for (u32 row = first_; row < last_; ++row) pending_[row] = {};
        first_ = ~0u;
        last_ = 0;
    }

private:
    struct Span { u32 from = 0, to = 0; };
    std::vector<glm::vec4> texels_;
    std::vector<Span> pending_;
    FreeRanges free_;
    u32 first_ = ~0u, last_ = 0;
    u64 revision_ = nextRevision();
};

}  // namespace esengine
