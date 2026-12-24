// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PathTraffic.hpp
 * @brief   Things that move along paths in order, each no nearer the one before it than a spacing: a conveyor's items, a queue.
 *
 * @details Nothing here runs per frame. An item is written once when it comes (which path, which place in the order, how far the path
 *          had run when it stood at the start), and where it is follows from the clock: on its own way, or standing in the queue behind
 *          the front one. The vertex stage works that out for each item it draws (TrafficLayout.hpp has the formula); distanceOf() is the
 *          same answer for the CPU. An item leaving the front, or a path changing speed, rewrites the path's own three texels; one
 *          leaving from the middle rewrites those behind it.
 *
 *          Every item of a path keeps the path's spacing. The front one stops at `stop` and waits there until it leaves.
 */
#pragma once

#include "TrafficLayout.hpp"
#include "../core/Types.hpp"
#include "../ecs/RegistrySystems.hpp"
#include "../ecs/components/PathRiders.hpp"

#include <glm/glm.hpp>

#include <span>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace esengine::traffic {

/** Values in slots that are reused, each named by a number that no later holder of the slot has: 0 names nothing. */
template <typename T>
class Slots {
    static constexpr u32 INDEX_BITS = 20;

public:
    static constexpr u32 MOST = 1u << INDEX_BITS;

    u32 add(T value) {
        u32 index;
        if (!free_.empty()) {
            index = free_.back();
            free_.pop_back();
        } else {
            if (entries_.size() >= MOST) return 0;
            index = static_cast<u32>(entries_.size());
            entries_.emplace_back();
        }
        Entry& entry = entries_[index];
        entry.value = std::move(value);
        entry.live = true;
        ++live_;
        return (entry.generation << INDEX_BITS) | index;
    }

    void remove(u32 id) {
        T* value = find(id);
        if (!value) return;
        *value = T{};
        const u32 index = id & (MOST - 1);
        Entry& entry = entries_[index];
        entry.live = false;
        entry.generation = entry.generation == (~0u >> INDEX_BITS) ? 1 : entry.generation + 1;
        free_.push_back(index);
        --live_;
    }

    T* find(u32 id) {
        const u32 index = id & (MOST - 1);
        if (index >= entries_.size() || !entries_[index].live || entries_[index].generation != id >> INDEX_BITS) return nullptr;
        return &entries_[index].value;
    }
    const T* find(u32 id) const { return const_cast<Slots*>(this)->find(id); }

    /// For a walk over every slot: the id in it, 0 for an empty one.
    u32 idAt(u32 index) const { return entries_[index].live ? (entries_[index].generation << INDEX_BITS) | index : 0; }
    u32 slots() const { return static_cast<u32>(entries_.size()); }
    u32 size() const { return live_; }

    void clear() {
        // The numbers handed out stay spent.
        for (u32 i = 0; i < slots(); ++i) if (const u32 id = idAt(i)) remove(id);
    }

private:
    struct Entry { T value; u32 generation = 1; bool live = false; };
    std::vector<Entry> entries_;
    std::vector<u32> free_;
    u32 live_ = 0;
};

class PathTraffic : public ecs::RegistrySystem {
public:
    static constexpr u32 SAMPLE_FLOATS = 7;

    /**
     * @brief A path, from points evenly spaced along it: seven floats each, position then orientation (x, y, z, w).
     * @param stop  How far along the front item goes. Past @p length is the length.
     * @return Its name, 0 when the numbers describe no path or the table has no room.
     */
    u32 addPath(std::span<const f32> samples, f64 length, f64 speed, f64 spacing, f64 stop);
    /** Its items go with it. */
    void removePath(u32 path);
    void setSpeed(u32 path, f64 speed);
    bool hasPath(u32 path) const { return paths_.find(path) != nullptr; }
    u32 countOn(u32 path) const;

    /** Items @p entity's mesh is drawn for: what its PathRiders holds. One set an entity; they go when it does. */
    u32 addSet(Entity entity, Shared<const RiderSet>& shared);
    u32 countIn(u32 set) const;

    /**
     * @brief An item of @p set on @p path, @p distance along it.
     * @param colour  0xBBGGRR, multiplied into the set's colour.
     * @return Its name, 0 when there is no room for it there.
     */
    u32 enter(u32 path, u32 set, f64 distance, u32 colour);
    bool leave(u32 item);
    /** How far along its path an item is now; below 0 for one that is gone. */
    f64 distanceOf(u32 item) const;
    /** When the front item gets to the stop if nothing changes until then; the time now for one that stands there, infinity for none. */
    f64 arrivalOf(u32 path) const;
    /** The item furthest along, 0 on an empty path. */
    u32 front(u32 path) const;
    /** The item behind @p item, 0 for the last. */
    u32 behind(u32 item) const;

    /**
     * @brief The time.
     * @param now    What things that happen from here on happen at.
     * @param shown  What the picture is of: the same, or a little earlier where a game steps in ticks and draws between them.
     */
    void setClock(f64 now, f64 shown);
    f64 now() const { return now_; }
    u32 pathCount() const { return paths_.size(); }
    u32 itemCount() const { return items_.size(); }
    const Shared<TrafficTable>& table() const { return table_; }

    /**
     * @brief Calls @p visit(entity, lost) for each set that looks different since the last call: one an item came to or left, and every
     *        one with items when the clock moved. @p lost where a path its items were on is gone.
     */
    template <typename Visit>
    void takeChanged(Visit&& visit) {
        for (const u32 id : changed_) {
            Set* set = sets_.find(id);
            if (!set) continue;
            visit(set->entity, set->lost);
            set->changed = set->lost = false;
        }
        changed_.clear();
    }

private:
    struct Path {
        f64 speed = 0, spacing = 0, stop = 0, perMetre = 0;
        /// How far the path had run at `time`, and how far its queue still lagged behind where it is going to stand.
        f64 time = 0, run = 0, lag = 0;
        /// What the table's numbers count from: they are floats, and a belt runs for days.
        f64 runFrom = 0;
        i64 orderFrom = 0;
        i64 head = 0;
        u32 front = 0, back = 0, count = 0;
        u32 at = 0, samplesAt = 0, samples = 0;
        glm::vec3 lo{0.0f}, hi{0.0f};
    };
    struct Item {
        u32 path = 0, set = 0;
        u32 ahead = 0, behind = 0;
        /// Its place in the set.
        u32 slot = 0;
        i64 order = 0;
        /// How far the path had run when it stood at the start.
        f64 entered = 0;
        u32 colour = 0xFFFFFF;
    };
    struct Set {
        Entity entity;
        Shared<RiderSet> shared;
        u32 capacity = 0;
        std::vector<u32> items;
        /// The paths of shared->boxes.
        std::vector<u32> paths;
        std::unordered_set<u32> knows;
        bool changed = false, lost = false;
    };

    f64 runOf(const Path& path) const { return path.run + path.speed * (now_ - path.time); }
    f64 lagOf(const Path& path) const;
    /** How far a path may run before its table numbers are counted afresh. */
    static f64 mostRun(const Path& path);
    f64 along(const Path& path, const Item& item) const;
    /** Counts the path's run and lag from now. */
    void settle(Path& path);
    void writePath(const Path& path);
    void writeItem(const Path& path, const Item& item);
    /** Counts the table's numbers for a path afresh. */
    void recount(Path& path);
    /** Moves every item from @p id back by @p places in the order, each staying where it is now. */
    void reorder(Path& path, u32 id, i64 places);
    bool putInSet(Set& set, u32 id, Item& item);
    void takeFromSet(Item& item);
    void changed(u32 id, Set& set);
    static void fitBounds(RiderSet& shared);
    void dropSet(u32 id);

    void onEntityDestroyed(Entity entity) override;
    void onRegistryCleared() override;

    Shared<TrafficTable> table_ = makeShared<TrafficTable>();
    Slots<Path> paths_;
    Slots<Item> items_;
    Slots<Set> sets_;
    std::unordered_map<Entity, u32> set_of_;
    std::vector<u32> changed_;
    f64 now_ = 0.0;
    /// The next path to look at for numbers grown too large: a few a frame, not all of them at once.
    u32 look_at_ = 0;
};

}  // namespace esengine::traffic
