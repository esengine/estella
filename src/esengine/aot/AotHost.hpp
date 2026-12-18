// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotHost.hpp
 * @brief   The host half of the Estella ABI: packs rows and calls a compiled system.
 *
 * A compiled system never calls the engine, so everything it reads is packed
 * before the call. Components are reached through caller-supplied resolvers, so
 * this header stays engine-free. Rows are reused when neither the matching
 * entities nor the component addresses moved, as in sdk/src/ecs/aot/AotDispatch.ts.
 */
#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <functional>
#include <optional>
#include <span>
#include <utility>
#include <vector>

#include "estella_abi.h"
#include "AotRowPool.hpp"

namespace esengine::aot {

using SystemFn = void (*)(es_addr_t);
/** What lets a record buffer a system grew go (the module's es_records_free), after the host has read it. */
using RecordsFree = void (*)(es_addr_t);

/** Where one component's bytes are for an entity, or `nullptr` if it has none. */
using ComponentAt = std::function<void*(std::uint32_t)>;

/**
 * Raw ids of the entities a component's storage holds. Empty means nobody has
 * it; `nullopt` means this host cannot enumerate the column and the caller must
 * widen. Reading the second as the first drops every row.
 */
using Candidates = std::optional<std::span<const std::uint32_t>>;

/** Asked per call because a pool grows between calls. */
using CandidatesOf = std::function<Candidates()>;

/**
 * One number over every pool's version: whether any stored component moved.
 * When `known` is false a held address must be re-resolved, never trusted.
 */
struct WorldStamp {
    double at = 0.0;
    bool known = false;

    /** Unknown never equals anything. */
    bool operator==(const WorldStamp& o) const { return known && o.known && at == o.at; }
};

struct QuerySpec {
    std::vector<ComponentAt> comps;
    /** Parallel to `comps`. Optional: an empty or nullopt entry only fails to narrow. */
    std::vector<CandidatesOf> sources;
    /**
     * An event reader's slot: this call's payloads, which the SDK reports before it (es_aot_payloads). Its rows
     * are (0, payload), as on the web road: no entity carries an event. Repacked every call.
     */
    const std::vector<void*>* payloads = nullptr;
};

/**
 * The shortest column this query names, or nullopt when none could say. Any
 * column bounds the matches, so the shortest bounds them best; `run` still
 * filters.
 */
inline Candidates narrowest(const QuerySpec& spec) {
    Candidates best;
    for (const CandidatesOf& source : spec.sources) {
        if (!source) continue;
        const Candidates got = source();
        if (!got) continue;
        if (!best || got->size() < best->size()) best = got;
    }
    return best;
}

/** Whether the caller can skip enumerating the world. True for no queries. */
inline bool narrows(std::span<const QuerySpec> queries) {
    for (const QuerySpec& q : queries) {
        if (!narrowest(q)) return false;
    }
    return true;
}

struct BoundSystem;
using ResourceLookup = std::function<void*(const char*)>;

/**
 * Held by the caller so the vectors keep their capacity between frames. Rows
 * survive a `run` only when the next one can reuse them.
 */
class CallArena {
public:
    /** The capacities the web road's arena has (AotContext): commands, and event records in doubles. */
    explicit CallArena(std::uint32_t cmdCap = 256, std::uint32_t eventCap = 512) : cmds_(cmdCap), events_(eventCap) {}

    std::uint32_t commandCapacity() const { return static_cast<std::uint32_t>(cmds_.size()); }

    /** The event records the last `run` appended: per record its writer slot, then its fields, in doubles. */
    std::span<const double> events() const {
        return std::span<const double>(events_.data(), std::min<std::size_t>(eventCount_, events_.size()));
    }

    /**
     * Entities the last `run` covered, summed across queries, whether or not it
     * repacked. A ceiling on it shows the dispatcher is not scanning the world.
     */
    std::uint32_t candidatesWalked() const { return walked_; }

    /** Zero when the last `run` reused last frame's rows. */
    std::uint32_t rowsPacked() const { return packed_; }

private:
    friend std::span<const EsCmd> run(SystemFn, std::span<const std::uint32_t>,
                                      std::span<const QuerySpec>, std::span<void* const>,
                                      CallArena&, WorldStamp, RecordsFree);
    friend std::span<const EsCmd> runBound(const BoundSystem&, std::span<const std::uint32_t>,
                                         const ResourceLookup&, CallArena&, WorldStamp, bool*, RecordsFree);
    std::vector<es_addr_t> rows_;
    std::vector<EsQueryRows> queries_;
    std::vector<es_addr_t> resources_;
    std::vector<void*> resourcePointers_;
    std::vector<std::size_t> starts_;
    std::vector<std::uint32_t> counts_;
    std::vector<EsCmd> cmds_;
    std::uint32_t count_ = 0;
    std::vector<double> events_;
    std::uint32_t eventCount_ = 0;
    EsEventOut eventOut_{};
    std::uint32_t walked_ = 0;
    std::uint32_t packed_ = 0;
    // Every column the rows came from, by identity: a pool can gain a member
    // without moving an address, so the stamp alone cannot tell.
    WorldStamp packedAt_;
    std::vector<std::span<const std::uint32_t>> from_;
    // Per-call scratch, kept so a steady frame allocates nothing.
    std::vector<std::span<const std::uint32_t>> lists_;
    std::vector<std::span<const std::uint32_t>> columns_;
    EsSysCtx ctx_{};
};

/**
 * A row is kept only when every component resolves. `fallback` is walked only
 * by a query that cannot narrow itself; ask {@link narrows} first. The caller
 * applies the returned commands: a despawn invalidates the rows handed over.
 */
inline std::span<const EsCmd> run(SystemFn fn,
                                  std::span<const std::uint32_t> fallback,
                                  std::span<const QuerySpec> queries,
                                  std::span<void* const> resources,
                                  CallArena& arena,
                                  WorldStamp world = {},
                                  RecordsFree freeRecords = nullptr) {
    // A freed slot in a script column resolves nothing, so the completeness
    // check below drops it like any other miss.
    arena.walked_ = 0;
    arena.lists_.assign(queries.size(), {});
    arena.columns_.clear();
    // A query on the fallback list cannot tell whether its matches changed, so
    // it gives up row reuse.
    bool narrowedEvery = !queries.empty();
    for (std::size_t q = 0; q < queries.size(); ++q) {
        // An event reader's rows are this call's payloads: nothing says last frame's still stand.
        if (queries[q].payloads != nullptr) { narrowedEvery = false; arena.lists_[q] = {}; continue; }
        Candidates best;
        for (const CandidatesOf& source : queries[q].sources) {
            if (!source) continue;
            const Candidates got = source();
            if (!got) continue;
            arena.columns_.push_back(*got);
            if (!best || got->size() < best->size()) best = got;
        }
        if (!best) narrowedEvery = false;
        arena.lists_[q] = best ? *best : fallback;
        arena.walked_ += static_cast<std::uint32_t>(arena.lists_[q].size());
    }

    bool reuse = narrowedEvery && (world == arena.packedAt_)
        && arena.from_.size() == arena.columns_.size();
    for (std::size_t c = 0; reuse && c < arena.columns_.size(); ++c) {
        if (arena.columns_[c].data() != arena.from_[c].data()
            || arena.columns_[c].size() != arena.from_[c].size()) {
            reuse = false;
        }
    }

    arena.packed_ = 0;
    if (!reuse) {
        arena.rows_.clear();
        arena.queries_.assign(queries.size(), EsQueryRows{});
        // Offsets first, addresses after: the shared row vector reallocates as
        // later queries grow it.
        auto& starts = arena.starts_;
        auto& counts = arena.counts_;
        starts.resize(queries.size());
        counts.assign(queries.size(), 0);
        for (std::size_t q = 0; q < queries.size(); ++q) {
            starts[q] = arena.rows_.size();
            if (queries[q].payloads != nullptr) {
                for (void* payload : *queries[q].payloads) {
                    arena.rows_.push_back(es_addr_t{0});
                    arena.rows_.push_back(reinterpret_cast<es_addr_t>(payload));
                    ++counts[q];
                }
                arena.packed_ += counts[q];
                continue;
            }
            const auto& comps = queries[q].comps;
            for (std::uint32_t e : arena.lists_[q]) {
                const std::size_t mark = arena.rows_.size();
                arena.rows_.push_back(static_cast<es_addr_t>(e));
                bool complete = true;
                for (const auto& at : comps) {
                    void* p = at(e);
                    if (p == nullptr) { complete = false; break; }
                    arena.rows_.push_back(reinterpret_cast<es_addr_t>(p));
                }
                if (complete) ++counts[q];
                else arena.rows_.resize(mark);
            }
            arena.packed_ += counts[q];
        }
        for (std::size_t q = 0; q < queries.size(); ++q) {
            arena.queries_[q].rows = reinterpret_cast<es_addr_t>(arena.rows_.data() + starts[q]);
            arena.queries_[q].count = counts[q];
        }
        // Only a table that narrowed every query can be reused.
        arena.packedAt_ = narrowedEvery ? world : WorldStamp{};
        arena.from_ = arena.columns_;
    }

    arena.resources_.assign(resources.size(), es_addr_t{});
    for (std::size_t r = 0; r < resources.size(); ++r) {
        arena.resources_[r] = reinterpret_cast<es_addr_t>(resources[r]);
    }

    arena.count_ = 0;
    arena.ctx_.queries = reinterpret_cast<es_addr_t>(arena.queries_.data());
    arena.ctx_.resources = reinterpret_cast<es_addr_t>(arena.resources_.data());
    arena.ctx_.cmdBuf = reinterpret_cast<es_addr_t>(arena.cmds_.data());
    arena.ctx_.cmdCap = arena.commandCapacity();
    arena.ctx_.cmdCount = reinterpret_cast<es_addr_t>(&arena.count_);
    arena.eventCount_ = 0;
    arena.eventOut_.buf = reinterpret_cast<es_addr_t>(arena.events_.data());
    arena.eventOut_.cap = static_cast<es_addr_t>(arena.events_.size());
    arena.eventOut_.count = reinterpret_cast<es_addr_t>(&arena.eventCount_);
    arena.ctx_.events = reinterpret_cast<es_addr_t>(&arena.eventOut_);
    arena.ctx_.parallel = parallelEntry();

    fn(reinterpret_cast<es_addr_t>(&arena.ctx_));

    // Records past this arena's room moved to a buffer of the module's own (records.h): copied home, this arena
    // grown to the room the call needed so the next one fits, and the module's buffer let go by the module.
    if (arena.ctx_.cmdBuf != reinterpret_cast<es_addr_t>(arena.cmds_.data())) {
        const es_addr_t grown = arena.ctx_.cmdBuf;
        arena.cmds_.resize(static_cast<std::size_t>(arena.ctx_.cmdCap));
        std::memcpy(arena.cmds_.data(), reinterpret_cast<const void*>(grown), sizeof(EsCmd) * arena.count_);
        if (freeRecords != nullptr) freeRecords(grown);
    }
    if (arena.eventOut_.buf != reinterpret_cast<es_addr_t>(arena.events_.data())) {
        const es_addr_t grown = arena.eventOut_.buf;
        arena.events_.resize(static_cast<std::size_t>(arena.eventOut_.cap));
        std::memcpy(arena.events_.data(), reinterpret_cast<const void*>(grown), sizeof(double) * arena.eventCount_);
        if (freeRecords != nullptr) freeRecords(grown);
    }
    return std::span<const EsCmd>(arena.cmds_.data(), arena.count_);
}

/**
 * A component handed over as memory: rows at a stride and a sparse table of
 * `slot + 1` by entity index, as `ScriptPool::span` gives. Asking the scripting
 * language per entity per frame is the cost AOT exists to remove.
 */
struct RowSpan {
    const std::uint32_t* sparse = nullptr;
    std::uint32_t sparseCount = 0;
    unsigned char* rows = nullptr;
    std::uint32_t stride = 0;
    /** Entity::Layout::INDEX_MASK, passed so this header stays engine-free. */
    std::uint32_t indexMask = 0;
    /**
     * Slot to raw entity, so the column can be enumerated. Null where the owner
     * reported none, the one reason a script component fails to narrow.
     */
    const std::uint32_t* owners = nullptr;
    /** A high-water mark: slots are reused, not compacted, so the array has
     *  holes; see {@link NO_OWNER}. */
    std::uint32_t ownerCount = 0;
};

/** `Entity::INVALID_RAW`, so a hole resolves to no row and the filter drops it. */
inline constexpr std::uint32_t NO_OWNER = 0xFFFFFFFFu;

/** Zero in the table means absent. */
inline void* rowAt(const RowSpan& span, std::uint32_t entity) {
    const std::uint32_t at = entity & span.indexMask;
    if (at >= span.sparseCount) return nullptr;
    const std::uint32_t slot = span.sparse[at];
    if (slot == 0u) return nullptr;
    return span.rows + static_cast<std::size_t>(slot - 1u) * span.stride;
}

/** For rows that will not move while the resolver is held. */
inline ComponentAt fromRows(const RowSpan& span) {
    return [span](std::uint32_t entity) -> void* { return rowAt(span, entity); };
}

/**
 * For rows that move as the pool grows: reads through a slot the owner
 * overwrites. The slot must outlive the resolver; a null one is absent.
 */
inline ComponentAt fromMovingRows(const RowSpan* slot) {
    return [slot](std::uint32_t entity) -> void* {
        return slot == nullptr ? nullptr : rowAt(*slot, entity);
    };
}

/**
 * Returns nullopt, not empty, when no owner array was reported: "did not say"
 * is not "is empty".
 */
inline CandidatesOf fromMovingOwners(const RowSpan* slot) {
    return [slot]() -> Candidates {
        if (slot == nullptr || slot->owners == nullptr) return std::nullopt;
        return std::span<const std::uint32_t>(slot->owners, slot->ownerCount);
    };
}

/** By name, because the artifact cannot know this host's type ids. */
using ComponentLookup = std::function<ComponentAt(const char*)>;

/**
 * An event a query slot reads, by name: where its payloads for the next call are, or null for a name that is no
 * event this host was told of. Optional: without it a reader's system is left unbound.
 */
using EventLookup = std::function<const std::vector<void*>*(const char*)>;

/**
 * Optional, unlike `ComponentLookup`: narrowing is an optimisation and must not
 * change which rows a system sees.
 */
using CandidateLookup = std::function<CandidatesOf(const char*)>;

/**
 * Resources are looked up per call rather than kept: a host may move one
 * between frames, and an address is promised for one call only.
 */
struct BoundSystem {
    SystemFn fn = nullptr;
    std::vector<QuerySpec> queries;
    std::vector<const char*> resourceNames;
};

/**
 * A component or resource the host cannot name leaves `fn` null, so the system
 * is not run rather than crashing at the first row.
 */
inline BoundSystem bind(const EsSystemDecl& decl,
                        const ComponentLookup& components,
                        const ResourceLookup& resources,
                        const CandidateLookup& candidates = {},
                        const EventLookup& events = {}) {
    BoundSystem out;
    out.queries.resize(decl.queryCount);
    for (std::uint32_t q = 0; q < decl.queryCount; ++q) {
        const EsQueryDecl& qd = decl.queries[q];
        // A reader's slot names its event alone.
        if (qd.count == 1 && events) {
            if (const std::vector<void*>* payloads = events(qd.comps[0])) {
                out.queries[q].payloads = payloads;
                continue;
            }
        }
        for (std::uint32_t c = 0; c < qd.count; ++c) {
            ComponentAt at = components(qd.comps[c]);
            if (!at) return {};
            out.queries[q].comps.push_back(std::move(at));
            // A falsy entry, not none, keeps `sources` parallel to `comps`.
            out.queries[q].sources.push_back(candidates ? candidates(qd.comps[c]) : CandidatesOf{});
        }
    }
    for (std::uint32_t r = 0; r < decl.resourceCount; ++r) {
        if (resources(decl.resources[r]) == nullptr) return {};
        out.resourceNames.push_back(decl.resources[r]);
    }
    out.fn = decl.fn;
    return out;
}

/** Resolves resources for this call; see {@link run} for `fallback`. */
inline std::span<const EsCmd> runBound(const BoundSystem& bound,
                                       std::span<const std::uint32_t> fallback,
                                       const ResourceLookup& resources,
                                       CallArena& arena,
                                       WorldStamp world = {}, bool* runnable = nullptr,
                                       RecordsFree freeRecords = nullptr) {
    if (runnable) *runnable = false;
    if (bound.fn == nullptr) return {};
    auto& addresses = arena.resourcePointers_;
    addresses.clear();
    addresses.reserve(bound.resourceNames.size());
    for (const char* name : bound.resourceNames) {
        void* address = resources(name);
        if (address == nullptr) return {};
        addresses.push_back(address);
    }
    if (runnable) *runnable = true;
    return run(bound.fn, fallback, bound.queries, addresses, arena, world, freeRecords);
}

/**
 * The hash a compiled artifact exports, as this host computes it. Mixing in the
 * address width stops a 32-bit artifact loading into a 64-bit host.
 */
inline std::uint64_t abiHash(std::uint64_t contract) {
    return contract ^ (0x9e3779b97f4a7c15ULL * sizeof(es_addr_t));
}

}  // namespace esengine::aot
