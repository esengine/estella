// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Derived.hpp
 * @brief   What kept render state was made from, so that it knows when it is out of date.
 *
 * @details A source is something kept state can be made from that changes: the GPU device, the render origin. Each has a
 *          revision that differs from the one it had before it changed. State made inside tracked() records every source
 *          read while it was made, with its revision then, and is stale once any of them has moved.
 *
 *          The calls that use a source read it: creating a GPU object reads the device. A cache that makes its state through
 *          them has named its inputs by making it. Resources (meshes, materials, textures) carry revisions of their own
 *          (Revision.hpp); a source is for what is not a resource.
 *
 *          The SDK's sdk/src/render/derivedState.ts is the same model, for the state the SDK keeps.
 */
#pragma once

#include "Types.hpp"

#include <utility>
#include <vector>

namespace esengine {

/** @brief Something kept state can be made from: a revision that differs from the last one once it has changed. */
class Source {
public:
    explicit Source(const char* name) : name_(name) {}
    virtual ~Source() = default;
    Source(const Source&) = delete;
    Source& operator=(const Source&) = delete;

    /// What the source is, as a person reads it: "GPU device", "render origin".
    const char* name() const { return name_; }
    /// A number that differs from the one before once the source has changed.
    virtual u64 revision() const = 0;

private:
    const char* name_;
};

/** @brief The sources some state was made from, each with its revision then. */
class Inputs {
public:
    /// Whether any source has moved since. Empty inputs (state made from nothing tracked) are never stale.
    bool stale() const {
        for (const auto& [source, revision] : read_) {
            if (source->revision() != revision) return true;
        }
        return false;
    }

    /// The names of the sources that have moved since, for a report of why state was made again.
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
/// The inputs of the state being made now, innermost last. One stack per thread: a worker makes its own state.
inline std::vector<Inputs*>& scopes() {
    thread_local std::vector<Inputs*> stack;
    return stack;
}
}  // namespace derived_detail

/** @brief Records that the state being made reads `source`. Outside tracked() it does nothing. */
inline void readSource(const Source& source) {
    auto& stack = derived_detail::scopes();
    if (!stack.empty()) stack.back()->add(source, source.revision());
}

/**
 * @brief Runs `make` and returns what it read. What inner state read is also read by the state around it: an outer cache
 *        made from an inner one depends on what the inner one was made from.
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

/** @brief Adds the inputs of kept state to the state being made around it, when it is used without being made again. */
inline void readInputs(const Inputs& inputs) {
    auto& stack = derived_detail::scopes();
    if (!stack.empty()) stack.back()->join(inputs);
}

}  // namespace esengine
