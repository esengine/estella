// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../../core/Types.hpp"

#include <chrono>
#include <string>
#include <unordered_map>
#include <vector>

namespace esengine {

struct GfxSubmission {
    u32 passes = 0;
    u32 draws = 0;
    u32 binds = 0;
    f64 atMs = 0.0;
    std::string work;
    u32 workShare = 0;
};

class SubmissionTally {
public:
    void pass() { pass(current_); }
    void pass(u32 work) { ++open_.passes; ++works_[work].passes; }
    u32 currentWork() const { return current_; }
    void draw() { ++open_.draws; }
    void bind() { ++open_.binds; ++works_[current_].binds; }

    u32 enterWork(const std::string& name) {
        const u32 before = current_;
        const auto [it, added] = index_.try_emplace(name, static_cast<u32>(works_.size()));
        if (added) works_.push_back({name});
        current_ = it->second;
        return before;
    }
    void leaveWork(u32 before) { current_ = before; }

    void submitted() {
        if (open_.passes == 0 && open_.draws == 0 && open_.binds == 0) return;
        ++count_;
        if (open_.passes > most_passes_.passes) keep(most_passes_, &Work::passes);
        if (open_.binds > most_binds_.binds) keep(most_binds_, &Work::binds);
        open_ = {};
        for (Work& work : works_) work.passes = work.binds = 0;
    }

    u64 count() const { return count_; }
    const GfxSubmission& mostPasses() const { return most_passes_; }
    const GfxSubmission& mostBinds() const { return most_binds_; }

private:
    struct Work {
        std::string name;
        u32 passes = 0;
        u32 binds = 0;
    };

    void keep(GfxSubmission& peak, u32 Work::*measure) const {
        peak = open_;
        peak.atMs = std::chrono::duration<f64, std::milli>(std::chrono::system_clock::now().time_since_epoch()).count();
        const Work* top = &works_.front();
        for (const Work& work : works_) {
            if (work.*measure > top->*measure) top = &work;
        }
        peak.work = top->name;
        peak.workShare = top->*measure;
    }

    GfxSubmission open_;
    GfxSubmission most_passes_;
    GfxSubmission most_binds_;
    u64 count_ = 0;
    u32 current_ = 0;
    std::vector<Work> works_{Work{}};
    std::unordered_map<std::string, u32> index_{{std::string(), 0u}};
};

class SubmissionWork {
public:
    SubmissionWork(SubmissionTally& tally, const std::string& name) : tally_(tally), before_(tally.enterWork(name)) {}
    ~SubmissionWork() { tally_.leaveWork(before_); }
    SubmissionWork(const SubmissionWork&) = delete;
    SubmissionWork& operator=(const SubmissionWork&) = delete;

private:
    SubmissionTally& tally_;
    u32 before_;
};

}  // namespace esengine
