// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotDispatcher.hpp
 * @brief   A loaded module's systems, bound once and callable by index.
 *
 * Systems run by index so the per-frame path does no name lookup. Component
 * lookups come from the caller, because which components a host can name
 * differs by host. Commands are returned, not applied: a despawn invalidates
 * the rows just handed over. Each system has its own arena so rows can persist.
 */
#pragma once

#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "esengine/aot/AotHost.hpp"
#include "esengine/aot/AotModule.hpp"

namespace esengine::aot {

class Dispatcher {
public:
    /**
     * True when the module opened and agreed about the engine. A system with a
     * component this host cannot name is left unbound, not refused; `boundAt`
     * says which ones resolved.
     */
    bool install(const char* path, std::uint64_t expected,
                 const ComponentLookup& components, const ResourceLookup& resources,
                 std::string* why = nullptr, const CandidateLookup& candidates = {},
                 std::optional<std::uint64_t> expectedContract = std::nullopt, const EventLookup& events = {}) {
        // Stage a complete replacement before touching the live module; the
        // staged owner closes its library on refusal or a throw.
        Dispatcher next;
        if (!next.module_.open(path, expected, why)) return false;
        if (expectedContract && next.module_.contract() != 0 && next.module_.contract() != *expectedContract) {
            if (why) *why = "module and manifest are from different builds";
            return false;
        }
        next.components_ = components;
        next.resources_ = resources;
        next.candidates_ = candidates;
        next.events_ = events;
        for (const EsSystemDecl& decl : next.module_.systems()) {
            next.names_.push_back(decl.name != nullptr ? decl.name : "");
            next.bound_.push_back(::esengine::aot::bind(decl, next.components_, next.resources_, next.candidates_, next.events_));
        }
        next.arenas_ = std::vector<CallArena>(next.bound_.size());
        // These swaps cannot throw; next now owns and retires the old runtime.
        std::swap(module_, next.module_);
        names_.swap(next.names_);
        bound_.swap(next.bound_);
        arenas_.swap(next.arenas_);
        components_.swap(next.components_);
        resources_.swap(next.resources_);
        candidates_.swap(next.candidates_);
        events_.swap(next.events_);
        return true;
    }

    /** Systems the module declared, bound or not. */
    std::size_t count() const { return bound_.size(); }

    /** Which build the open module is, or 0 where it cannot say. */
    std::uint64_t contract() const { return module_.contract(); }

    const char* nameAt(std::size_t i) const { return i < names_.size() ? names_[i] : ""; }

    bool boundAt(std::size_t i) const { return i < bound_.size() && bound_[i].fn != nullptr; }

    /**
     * Whether every query of that system names its own candidates, so `run` may
     * get an empty fallback. Asked per frame: a script pool exists only once an
     * entity has that component. False when unbound; ignoring it is only slower.
     */
    bool narrowsAt(std::size_t i) const {
        if (i >= bound_.size() || bound_[i].fn == nullptr) return false;
        return ::esengine::aot::narrows(bound_[i].queries);
    }

    /** Returns `npos` when absent. Called at install, not per frame. */
    std::size_t indexOf(const char* name) const {
        for (std::size_t i = 0; i < names_.size(); ++i) {
            if (names_[i] != nullptr && name != nullptr && std::strcmp(names_[i], name) == 0) return i;
        }
        return npos;
    }

    /**
     * `candidates` is the fallback, walked only by a query that cannot name its
     * own column; ask {@link narrowsAt} first. `world` decides whether last
     * frame's rows still stand. Resources are resolved per call because an
     * address is promised for one call only.
     */
    std::span<const EsCmd> run(std::size_t i, std::span<const std::uint32_t> candidates,
                               const ResourceLookup& resources, WorldStamp world = {}) {
        if (i >= bound_.size()) return {};
        // Retried per frame: a script-owned pool does not exist until an
        // entity has that component.
        if (bound_[i].fn == nullptr) {
            // Qualified: `std::bind` is visible through <functional> and takes anything.
            bound_[i] = ::esengine::aot::bind(module_.systems()[i], components_, resources_, candidates_, events_);
        }
        if (bound_[i].fn == nullptr) return {};
        bool runnable = false;
        const auto commands = runBound(bound_[i], candidates, resources, arenas_[i], world, &runnable, module_.recordsFree());
        if (!runnable) bound_[i].fn = nullptr;
        return commands;
    }

    /** The event records the last `run` of system `i` appended: per record its writer slot, then its fields. */
    std::span<const double> eventsAt(std::size_t i) const {
        return i < arenas_.size() ? arenas_[i].events() : std::span<const double>{};
    }

    /** What the last `run` threw, taken so the next starts clear. Ask it right after the run. */
    Thrown takeThrown() const { return module_.takeThrown(); }

    std::uint32_t candidatesWalked(std::size_t i) const {
        return i < arenas_.size() ? arenas_[i].candidatesWalked() : 0u;
    }

    std::uint32_t rowsPacked(std::size_t i) const {
        return i < arenas_.size() ? arenas_[i].rowsPacked() : 0u;
    }

    /** Forgets the bindings too, since they point into the module. */
    void reset() {
        bound_.clear();
        names_.clear();
        arenas_.clear();
        components_ = {};
        resources_ = {};
        candidates_ = {};
        events_ = {};
        module_.close();
    }

    static constexpr std::size_t npos = static_cast<std::size_t>(-1);

private:
    Module module_;
    std::vector<const char*> names_;
    std::vector<BoundSystem> bound_;
    // Kept so a system unbound at install can be retried as the world fills in.
    ComponentLookup components_;
    ResourceLookup resources_;
    // Absent on a host that cannot enumerate a column: every query then falls back.
    CandidateLookup candidates_;
    // Absent on a host the SDK reports no events to: a reader's system then stays unbound.
    EventLookup events_;
    // One per system, so a row table can outlive the call that built it.
    std::vector<CallArena> arenas_;
};

}  // namespace esengine::aot
