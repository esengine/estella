// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    SubmitOrder.hpp
 * @brief   Whether the queue has the commands that read a buffer, free of WebGPU so it can be tested without a device.
 */
#pragma once

#include "../../core/Types.hpp"

#include <algorithm>

namespace esengine::webgpu {

/** @brief The bytes of a buffer that commands the queue may not have yet read, and the last recording that read some. */
struct BufferReads {
    u64 last = 0;
    u32 from = 0;
    u32 to = 0;
};

/**
 * @brief Numbers what is recorded, and knows the newest the queue has.
 * @details A write to the queue lands before every command the queue does not have yet. A buffer (BufferReads) or a texture keeps the
 *          number of the last recording that used it, and one the queue does not have must be given to it before the write.
 */
class SubmitOrder {
public:
    /** @brief For what is read by commands that have no number: owed whenever anything waits. */
    static constexpr u64 kUnnumbered = ~u64{0};

    /** @brief A pass or a copy starts being recorded; what it reads is marked with recording(). */
    void begin() { ++recording_; }
    u64 recording() const { return recording_; }

    /** @brief The queue has everything recorded, but for a pass that is still open. */
    void submitted(bool passOpen) { submitted_ = passOpen ? recording_ - 1 : recording_; }

    /** @brief Whether something the queue does not have yet reads what was last read by @p lastRead. */
    bool owes(u64 lastRead) const { return lastRead > submitted_; }

    /** @brief The recording now made reads [from, to) of a buffer. */
    void read(BufferReads& reads, u32 from, u32 to) const {
        if (owes(reads.last)) reads = {recording_, std::min(reads.from, from), std::max(reads.to, to)};
        else reads = {recording_, from, to};
    }
    /**
     * @brief Whether something the queue does not have yet reads any of [from, to).
     * @details By range: draws take their constants from one buffer that each pass writes further along, and a write past what is
     *          read must not cost a submission.
     */
    bool owes(const BufferReads& reads, u32 from, u32 to) const { return owes(reads.last) && from < reads.to && to > reads.from; }

private:
    u64 recording_ = 0;
    u64 submitted_ = 0;
};

}  // namespace esengine::webgpu
