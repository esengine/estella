// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Derived.hpp
 * @brief   What kept render state was made from, so that it knows when it is out of date.
 *
 * State made inside tracked() records every Source it read (the GPU device, the render origin) with its revision then,
 * and is stale once any has moved. The calls that use a source read it, so a cache names its inputs by making its state.
 * Resources carry revisions of their own (Revision.hpp); a source is for what is not a resource. A key that folds many
 * inputs into one hash folds a source's revision(). sdk/src/render/derivedState.ts is the same model.
 */
#pragma once

#include "Types.hpp"

#include <utility>
#include <vector>

namespace esengine {

/** Something kept state is made from that changes; its revision differs from the last one once it has. */
class Source {
public:
    explicit Source(const char* name) : name_(name) {}
    virtual ~Source() = default;
    Source(const Source&) = delete;
    Source& operator=(const Source&) = delete;

    /// For people: "GPU device", "render origin".
    const char* name() const { return name_; }
    virtual u64 revision() const = 0;

private:
    const char* name_;
};

/** The sources some state was made from, each with its revision then. */
class Inputs {
public:
    /// Empty inputs (state made from nothing tracked) are never stale.
    bool stale() const {
        for (const auto& [source, revision] : read_) {
            if (source->revision() != revision) return true;
        }
        return false;
    }

    /// The sources that moved since, for a report of why state was made again.
    std::vector<const char*> changed() const {
        std::vector<const char*> names;
        for (const auto& [source, revision] : read_) {
            if (source->revision() != revision) names.push_back(source->name());
        }
        return names;
    }

    bool reads(const Source& source) const {
        for (const auto& entry : read_) {
            if (entry.first == &source) return true;
        }
        return false;
    }

    /// @internal Records `source` at its revision now, once.
    void add(const Source& source, u64 revision) {
        if (!reads(source)) read_.emplace_back(&source, revision);
    }

    /// @internal Adds what other state read.
    void join(const Inputs& other) {
        for (const auto& [source, revision] : other.read_) add(*source, revision);
    }

    void clear() { read_.clear(); }

private:
    std::vector<std::pair<const Source*, u64>> read_;
};

namespace derived_detail {
/// Innermost last. One stack per thread: a worker makes its own state.
inline std::vector<Inputs*>& scopes() {
    thread_local std::vector<Inputs*> stack;
    return stack;
}
}  // namespace derived_detail

/** Records that the state being made reads `source`. Outside tracked() it does nothing. */
inline void readSource(const Source& source) {
    auto& stack = derived_detail::scopes();
    if (!stack.empty()) stack.back()->add(source, source.revision());
}

/**
 * Runs `make` and returns what it read. What inner state read is also read by the state around it: an outer cache
 * made from an inner one depends on what the inner one was made from.
 */
template <typename Make>
Inputs tracked(Make&& make) {
    Inputs inputs;
    auto& stack = derived_detail::scopes();
    {
        stack.push_back(&inputs);
        struct Pop {
            std::vector<Inputs*>& stack;
            ~Pop() { stack.pop_back(); }
        } pop{stack};
        std::forward<Make>(make)();
    }
    if (!stack.empty()) stack.back()->join(inputs);
    return inputs;
}

/** Adds the inputs of kept state to the state being made around it, when it is used without being made again. */
inline void readInputs(const Inputs& inputs) {
    auto& stack = derived_detail::scopes();
    if (!stack.empty()) stack.back()->join(inputs);
}

/**
 * What something done rested on: content drawn into a kept target, bytes uploaded, objects made, a refusal remembered.
 * take() does the work and records the sources it read. Kept render state learns it is out of date this way and no
 * other (tools/check-derived-state.mjs enforces it).
 */
class Stamp {
public:
    template <typename Done>
    void take(Done&& done) {
        inputs_ = tracked(std::forward<Done>(done));
        taken_ = true;
    }
    /// For work that no call reading `source` was part of.
    void takeSource(const Source& source) {
        take([&] { readSource(source); });
    }
    /// Whether it was taken and none of what it rested on has moved since.
    bool current() const { return taken_ && !inputs_.stale(); }
    void clear() {
        taken_ = false;
        inputs_.clear();
    }
    std::vector<const char*> changed() const { return inputs_.changed(); }
    const Inputs& inputs() const { return inputs_; }

private:
    Inputs inputs_;
    bool taken_ = false;
};

}  // namespace esengine
