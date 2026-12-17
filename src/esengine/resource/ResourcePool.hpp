// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ResourcePool.hpp
 * @brief   Reference-counted resource pools with handles, path lookup and an eviction budget.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "../core/Types.hpp"
#include "Handle.hpp"

#include <string>
#include <unordered_map>
#include <vector>

namespace esengine::resource {

// =============================================================================
// ResourcePoolBase
// =============================================================================

/** @brief Lets ResourceManager treat pools of every resource type alike. */
class ResourcePoolBase {
public:
    virtual ~ResourcePoolBase() = default;

    virtual void release(u32 id) = 0;

    /** @brief Resources not yet freed, evictable ones included. */
    virtual usize size() const = 0;

    virtual void clear() = 0;
};

// =============================================================================
// ResourcePool Template
// =============================================================================

/**
 * @brief Resources in a dense array whose freed slots are recycled; entries with
 *        a path can be found and shared by it. Index 0 is a reserved sentinel.
 */
template<typename T>
class ResourcePool : public ResourcePoolBase {
public:
    struct Entry {
        Unique<T> resource;
        u32 refCount = 0;      ///< 0 = freed or evictable
        std::string path;
        u32 generation = 0;    ///< Bumped on free, so a stale handle misses
        usize bytes = 0;       ///< Charged against the eviction budget (0 = untracked)
        bool evictable = false;///< refCount==0 but kept as a cache entry in the LRU
        u32 lruPrev = 0;       ///< Intrusive LRU links (entry index; 0 = none)
        u32 lruNext = 0;
    };

    ResourcePool() {
        entries_.push_back({nullptr, 0, "", 0});
    }
    ~ResourcePool() override = default;

    ResourcePool(const ResourcePool&) = delete;
    ResourcePool& operator=(const ResourcePool&) = delete;
    ResourcePool(ResourcePool&&) = default;
    ResourcePool& operator=(ResourcePool&&) = default;

    /** @brief Adds a resource held once. A non-empty path takes over that path from any earlier owner. */
    Handle<T> add(Unique<T> resource, const std::string& path = "", usize bytes = 0) {
        u32 index;
        u32 gen;
        if (!freeList_.empty()) {
            index = freeList_.back();
            freeList_.pop_back();
            gen = entries_[index].generation;
            entries_[index] = {std::move(resource), 1, path, gen, bytes, false, 0, 0};
        } else {
            index = static_cast<u32>(entries_.size());
            gen = 0;
            entries_.push_back({std::move(resource), 1, path, 0, bytes, false, 0, 0});
        }
        residentBytes_ += bytes;
        auto handle = Handle<T>::fromParts(index, gen);
        claimPath_(handle);
        enforceBudget_();  // the new resource is held, so only other evictables can go
        return handle;
    }

    /**
     * @brief Visits every live resource, with the handle naming it.
     * @details For sweeps that must reach resources by identity rather than by
     *          path, including the ones created from pixels and never given one.
     */
    template<typename Fn>
    void forEachAlive(Fn&& fn) {
        for (usize i = 1; i < entries_.size(); ++i) {
            Entry& entry = entries_[i];
            if (!entry.resource) continue;
            fn(Handle<T>::fromParts(static_cast<u32>(i), entry.generation), *entry.resource);
        }
    }

    template<typename Fn>
    void forEachAlive(Fn&& fn) const {
        for (usize i = 1; i < entries_.size(); ++i) {
            const Entry& entry = entries_[i];
            if (!entry.resource) continue;
            fn(Handle<T>::fromParts(static_cast<u32>(i), entry.generation),
               static_cast<const T&>(*entry.resource));
        }
    }

    /** @brief Null for a stale handle and for an evictable entry, which only addRef revives. */
    T* get(Handle<T> handle) {
        if (!handle.isValid()) return nullptr;
        u32 idx = handle.index();
        if (idx >= entries_.size()) return nullptr;
        auto& entry = entries_[idx];
        if (entry.refCount == 0 || entry.generation != handle.generation()) {
            return nullptr;
        }
        return entry.resource.get();
    }

    const T* get(Handle<T> handle) const {
        if (!handle.isValid()) return nullptr;
        u32 idx = handle.index();
        if (idx >= entries_.size()) return nullptr;
        const auto& entry = entries_[idx];
        if (entry.refCount == 0 || entry.generation != handle.generation()) {
            return nullptr;
        }
        return entry.resource.get();
    }

    /** @brief Also finds evictable entries; the caller revives one with addRef. */
    Handle<T> findByPath(const std::string& path) const {
        auto it = pathToId_.find(path);
        if (it == pathToId_.end()) return Handle<T>();
        auto handle = Handle<T>(it->second);
        u32 idx = handle.index();
        if (idx < entries_.size() && entries_[idx].generation == handle.generation()) {
            return handle;
        }
        return Handle<T>();
    }

    void setPath(Handle<T> handle, const std::string& path) {
        if (!handle.isValid()) return;
        u32 idx = handle.index();
        if (idx >= entries_.size()) return;
        auto& entry = entries_[idx];
        if (entry.refCount > 0 && entry.generation == handle.generation() && !path.empty() && entry.path != path) {
            if (!entry.path.empty()) {
                pathToId_.erase(entry.path);
            }
            entry.path = path;
            claimPath_(handle);
        }
    }

    void addRef(Handle<T> handle) {
        if (!handle.isValid()) return;
        u32 idx = handle.index();
        if (idx >= entries_.size()) return;
        auto& entry = entries_[idx];
        if (entry.generation != handle.generation()) return;
        if (entry.evictable) {
            // The cache-hit path (findByPath, then addRef): out of the LRU, held again.
            lruRemove_(idx);
            entry.evictable = false;
            entry.refCount = 1;
        } else if (entry.refCount > 0) {
            entry.refCount++;
        }
    }

    void release(u32 id) override {
        u32 index = Handle<T>::extractIndex(id);
        u32 gen = Handle<T>::extractGeneration(id);
        if (index >= entries_.size()) return;
        auto& entry = entries_[index];
        if (entry.refCount == 0 || entry.generation != gen) return;
        if (--entry.refCount == 0) {
            if (budget_ == 0 || entry.path.empty()) {
                // findByPath is the only way to revive a cached entry, so a pathless
                // one would only squat on the budget.
                freeEntry_(index);
            } else {
                entry.evictable = true;
                lruPushBack_(index);
                enforceBudget_();
            }
        }
    }

    usize size() const override {
        return entries_.size() - freeList_.size() - 1;
    }

    void clear() override {
        entries_.clear();
        freeList_.clear();
        pathToId_.clear();
        residentBytes_ = 0;
        lruHead_ = 0;
        lruTail_ = 0;
        entries_.push_back({nullptr, 0, "", 0, 0, false, 0, 0});  // reserved sentinel (index 0)
    }

    // =========================================================================
    // Eviction budget: held → evictable → evicted
    // =========================================================================

    /**
     * @brief Sets the resident-byte budget. 0 (default) frees a resource the moment
     *        its refCount reaches 0; above 0, released resources with a path stay as
     *        evictable cache entries and are dropped oldest-first only when over budget.
     */
    void setBudget(usize bytes) {
        budget_ = bytes;
        enforceBudget_();
    }

    usize budget() const { return budget_; }

    /**
     * @brief Frees every evictable entry now, whatever the budget: the response to
     *        memory pressure. Held resources and the budget are untouched.
     * @return Number of entries freed
     */
    usize trimEvictables() {
        usize freed = 0;
        while (lruHead_ != 0) {
            freeEntry_(lruHead_);  // freeEntry_ → lruRemove_ advances lruHead_
            ++freed;
        }
        return freed;
    }

    /**
     * @brief For hot reload: the bytes behind `path` changed, so its resource is never
     *        handed out for it again. An evictable entry is freed now; a held one keeps
     *        its holders but loses its path, so its last release frees it.
     * @return True if a mapping for `path` existed
     */
    bool invalidatePath(const std::string& path) {
        auto it = pathToId_.find(path);
        if (it == pathToId_.end()) return false;
        u32 index = Handle<T>::extractIndex(it->second);
        u32 gen = Handle<T>::extractGeneration(it->second);
        pathToId_.erase(it);
        if (index >= entries_.size()) return true;
        auto& entry = entries_[index];
        if (entry.generation != gen) return true;
        entry.path.clear();
        if (entry.evictable) {
            freeEntry_(index);
        }
        return true;
    }

    /** @brief Bytes of held and evictable entries together. */
    usize residentBytes() const { return residentBytes_; }

    /** Moves the charge after one held resource has consumed the content of another. */
    void transferResidentBytes(Handle<T> target, Handle<T> source) {
        if (target == source || !get(target) || !get(source)) return;
        auto& to = entries_[target.index()];
        auto& from = entries_[source.index()];
        residentBytes_ -= to.bytes;
        to.bytes = from.bytes;
        from.bytes = 0;
    }

    usize evictableCount() const {
        usize n = 0;
        for (u32 i = lruHead_; i != 0; i = entries_[i].lruNext) ++n;
        return n;
    }

    bool isEvictable(Handle<T> handle) const {
        if (!handle.isValid()) return false;
        u32 idx = handle.index();
        if (idx >= entries_.size()) return false;
        const auto& entry = entries_[idx];
        return entry.generation == handle.generation() && entry.evictable;
    }

    u32 getRefCount(Handle<T> handle) const {
        if (!handle.isValid()) return 0;
        u32 idx = handle.index();
        if (idx >= entries_.size()) return 0;
        const auto& entry = entries_[idx];
        if (entry.generation != handle.generation()) return 0;
        return entry.refCount;
    }

    const std::string& getPath(Handle<T> handle) const {
        static const std::string empty;
        if (!handle.isValid()) return empty;
        u32 idx = handle.index();
        if (idx >= entries_.size()) return empty;
        const auto& entry = entries_[idx];
        if (entry.generation != handle.generation()) return empty;
        return entry.path;
    }

private:
    // Only the current owner has a path. A displaced holder keeps its resource
    // until release, and a displaced warm entry can be freed immediately.
    void claimPath_(Handle<T> handle) {
        const auto& path = entries_[handle.index()].path;
        if (path.empty()) return;
        invalidatePath(path);
        pathToId_[path] = handle.id();
    }

    void freeEntry_(u32 index) {
        auto& entry = entries_[index];
        if (entry.evictable) lruRemove_(index);
        if (!entry.path.empty()) {
            pathToId_.erase(entry.path);
        }
        residentBytes_ -= entry.bytes;
        entry.resource.reset();
        entry.path.clear();
        entry.bytes = 0;
        entry.evictable = false;
        entry.generation = (entry.generation + 1) & Handle<T>::GEN_MASK;
        freeList_.push_back(index);
    }

    /** Held entries are never evicted, so resident bytes can stay over the budget
     *  when the live set alone exceeds it. */
    void enforceBudget_() {
        if (budget_ == 0) return;
        while (residentBytes_ > budget_ && lruHead_ != 0) {
            freeEntry_(lruHead_);  // freeEntry_ → lruRemove_ advances lruHead_
        }
    }

    void lruPushBack_(u32 index) {
        auto& e = entries_[index];
        e.lruNext = 0;
        e.lruPrev = lruTail_;
        if (lruTail_ != 0) entries_[lruTail_].lruNext = index;
        else lruHead_ = index;
        lruTail_ = index;
    }

    void lruRemove_(u32 index) {
        auto& e = entries_[index];
        if (e.lruPrev != 0) entries_[e.lruPrev].lruNext = e.lruNext;
        else lruHead_ = e.lruNext;
        if (e.lruNext != 0) entries_[e.lruNext].lruPrev = e.lruPrev;
        else lruTail_ = e.lruPrev;
        e.lruPrev = 0;
        e.lruNext = 0;
    }

    std::vector<Entry> entries_;
    std::vector<u32> freeList_;
    std::unordered_map<std::string, u32> pathToId_;
    usize budget_ = 0;
    usize residentBytes_ = 0;
    u32 lruHead_ = 0;           ///< Oldest evictable entry, the next to evict; 0 = empty
    u32 lruTail_ = 0;
};

}  // namespace esengine::resource
