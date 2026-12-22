// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Registry.hpp
 * @brief   The ECS registry: entity lifetime, component storage and views.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

// Project includes
#include "../core/Log.hpp"
#include "../core/Revision.hpp"
#include "../core/Types.hpp"
#include "ComponentMask.hpp"
#include "Entity.hpp"
#include "SparseSet.hpp"
#include "View.hpp"
#include "ActiveView.hpp"
#include "EntityChangeJournal.hpp"
#include "Relation.hpp"
#include "TransformEpoch.hpp"
#include "components/Hierarchy.hpp"
#include "../events/Sink.hpp"

// Standard library
#include <algorithm>
#include <any>
#include <functional>
#include <queue>
#include <span>
#include <string>

namespace esengine::ecs {

// =============================================================================
// Registry Class
// =============================================================================

/**
 * @brief Entities, SparseSet component pools and views over them.
 *
 * @code registry.each<Position, Velocity>([&](Entity e, Position& p, Velocity& v) { p.x += v.x * dt; }); @endcode
 */
class Registry {
public:
    Registry() = default;
    ~Registry() = default;

    // Non-copyable, movable
    Registry(const Registry&) = delete;
    Registry& operator=(const Registry&) = delete;
    Registry(Registry&&) noexcept = default;
    Registry& operator=(Registry&&) noexcept = default;

    /** Identity of this registry, preserved by a move and by clear(). Use it for
     *  subscriptions and services that remain attached across scene reloads. */
    u64 instanceId() const { return instance_id_; }

    /** Identity of the current entity population. A bulk clear assigns a new ID
     *  before notifying observers. Compare this when retaining entity handles,
     *  draw data or simulation work across frames. */
    u64 entitySetId() const { return entity_set_id_; }

    // Local authoring state is distinct from effective activity. Disabling a
    // parent never overwrites a child's own switch. All engine consumers share
    // this derived answer, including JS queries through the registry binding.
    bool setEntityEnabled(Entity e, bool enabled) {
        if (!valid(e)) return false;
        const u8 off = enabled ? 0 : 1;
        if (disabled_[e.index()] == off) return true;
        disabled_[e.index()] = off;
        if (off) ++disabled_count_; else --disabled_count_;
        ++activity_epoch_;
        recordEntityChange(e, ENTITY_CHANGE_SUBTREE);
        return true;
    }
    bool isEntityEnabled(Entity e) const {
        return valid(e) && disabled_[e.index()] == 0;
    }

    bool isEntityActive(Entity e) const {
        if (!valid(e)) return false;
        if (disabled_count_ == 0) return true;
        ensureActivity();
        return inactive_[e.index()] == 0;
    }
    bool hasInactiveEntities() const { return disabled_count_ != 0; }
    /** Read current inactive handles. An empty output reports the required count. */
    i32 readInactiveEntities(std::span<u32> output) const {
        if (!hasInactiveEntities()) return 0;
        ensureActivity();
        const auto count = static_cast<usize>(std::count(inactive_.begin(), inactive_.end(), u8{1}));
        if (output.empty()) return static_cast<i32>(count);
        if (output.size() < count) return -1;
        usize written = 0;
        for (u32 index = 0; index < inactive_.size(); ++index) {
            if (inactive_[index]) output[written++] = Entity::make(index, generations_[index]).id();
        }
        return static_cast<i32>(written);
    }
    u32 activityEpoch() const { return activity_epoch_; }
    /** Stable for this registry's lifetime: every query asks, so WASM reads the counter instead of calling. */
    const u32* activityEpochAddress() const { return &activity_epoch_; }
    void invalidateActivityHierarchy(Entity root = INVALID_ENTITY) {
        if (disabled_count_) ++activity_epoch_;
        recordEntityChange(root, root == INVALID_ENTITY ? ENTITY_CHANGE_RESET : ENTITY_CHANGE_SUBTREE);
    }

    u32 watchEntityChanges() { return entity_changes_.watch(); }
    void unwatchEntityChanges(u32 reader) { entity_changes_.unwatch(reader); }
    double entityChangeSequence() const { return entity_changes_.sequence(); }
    double entityChangeResetEpoch() const {
        return entity_reset_epoch_ == RESET_EPOCH_LIMIT ? -1 : static_cast<double>(entity_reset_epoch_);
    }
    /** Stable for this registry's lifetime. WASM query walks read the counter directly between callbacks. */
    const u64* entityChangeResetEpochAddress() const { return &entity_reset_epoch_; }
    double componentMutationRevision(u32 component, bool topology) const {
        return entity_changes_.componentRevision(component, topology);
    }
    i32 readEntityChanges(double after, std::span<EntityChangeRow> output) const {
        return entity_changes_.read(after, output);
    }
    // Raw component producers publish their logical mutation here; merely
    // borrowing a mutable reference does not announce a write.
    void recordEntityChange(Entity entity, u32 flags = 0, u32 component = ENTITY_CHANGE_NO_COMPONENT) {
        entity_changes_.record(entity.id(), flags, component);
    }

    // Change detection: every write stamps the current tick; beginChangeRead() returns the read tick and advances.
    // patch, markChanged, add, replace and remove stamp; get does not (see setChangeAudit).

    /** @brief The tick a write made now is stamped with. */
    u32 changeTick() const { return change_tick_; }

    /** Compatibility spelling of instanceId(). */
    u64 identity() const { return instanceId(); }

    /**
     * @brief For a reader about to look: the tick it is looking at, after which the clock moves on.
     * @details Keep the answer; next time, changedSince(it) is what was written since this look. Stamps older than half the
     *          counter's range are lifted on the way, so an untouched component never reads as newer once the tick wraps.
     */
    u32 beginChangeRead() {
        const u32 seen = change_tick_;
        ++change_tick_;
        if (change_tick_ == 0) change_tick_ = 1;
        if ((change_tick_ & ((1u << 20) - 1)) == 0) {
            const u32 floor = change_tick_ - (1u << 30);
            for (auto& pool : pools_) if (pool) pool->clampStamps(floor);
        }
        return seen;
    }

    /** @brief Mutable access that says it writes: @p entity's T, stamped. Fatal where it has none, as get<T>() is. */
    template<typename T>
    T& patch(Entity entity) {
        auto* pool = getPool<T>();
        ES_VERIFY_FATAL(pool != nullptr, noPoolMessage(entity));
        T& component = pool->get(entity);
        pool->markChanged(entity, change_tick_);
        return component;
    }

    /** @brief Says @p entity's T was written, through a reference held from before. */
    template<typename T>
    void markChanged(Entity entity) {
        if (auto* pool = getPool<T>()) pool->markChanged(entity, change_tick_);
    }

    /** @brief markChanged by a component type id (componentTypeId): for a writer that names the type at run time, a script. */
    void markChangedById(u32 typeId, Entity entity) {
        if (typeId < pools_.size() && pools_[typeId]) pools_[typeId]->markChanged(entity, change_tick_);
    }

    /** @brief Whether @p entity's T was written, added or replaced after @p tick (an answer of beginChangeRead). */
    template<typename T>
    bool changedSince(Entity entity, u32 tick) const {
        const auto* pool = getPool<T>();
        return pool && tickAfter(pool->changedTick(entity), tick);
    }

    /** @brief changedSince by a component type id (componentTypeId), for a reader that names the type at run time. */
    bool changedSinceById(u32 typeId, Entity entity, u32 tick) const {
        if (typeId >= pools_.size() || !pools_[typeId]) return false;
        return tickAfter(pools_[typeId]->changedTickOf(entity), tick);
    }

    /** @brief Whether any T was written, added or removed after @p tick: the question a frame that may skip its walk asks first. */
    template<typename T>
    bool anyChangedSince(u32 tick) const {
        const auto* pool = getPool<T>();
        return pool && tickAfter(pool->lastChangedTick(), tick);
    }

    /**
     * @brief Calls @p visit(entity) for each T written or added after @p tick, until it returns true; returns whether one did.
     * @details A pass over the stamps alone, which sit in one array beside the components: the answer to "did any of the many
     *          that changed matter to me" without a lookup per component. A removal leaves nothing to visit (anyChangedSince
     *          sees it).
     */
    template<typename T, typename Visit>
    bool anyChangedSinceWhere(u32 tick, Visit&& visit) const {
        const auto* pool = getPool<T>();
        if (!pool || !tickAfter(pool->lastChangedTick(), tick)) return false;
        const u32* stamps = pool->changeTicks();
        const auto& entities = pool->entities();
        for (usize i = 0, n = entities.size(); i < n; ++i) {
            if (tickAfter(stamps[i], tick) && visit(entities[i])) return true;
        }
        return false;
    }

    /**
     * @brief anyChangedSinceWhere over every component type: calls @p visit(entity) for each component written or added after
     *        @p tick, whatever its type, until it returns true. A removal leaves nothing to visit; the entity change journal has it.
     */
    template<typename Visit>
    bool anyComponentChangedSinceWhere(u32 tick, Visit&& visit) const {
        for (const auto& pool : pools_) {
            if (!pool || !tickAfter(pool->lastChangedTick(), tick)) continue;
            for (const Entity entity : pool->entities()) {
                if (tickAfter(pool->changedTickOf(entity), tick) && visit(entity)) return true;
            }
        }
        return false;
    }

    /** @brief Whether any component of any type was written, added or removed after @p tick: a look at each pool, never at an entity. */
    bool anyComponentChangedSince(u32 tick) const {
        for (const auto& pool : pools_) {
            if (pool && tickAfter(pool->lastChangedTick(), tick)) return true;
        }
        return false;
    }

    /** @brief T's pool version: moves when a T is removed or the pool's storage moves (SparseSetBase::version). 0 with no pool. */
    template<typename T>
    u32 poolVersion() const {
        const auto* pool = getPool<T>();
        return pool ? pool->version() : 0;
    }

    /**
     * @brief Calls @p visit(entity, component) for each T written, added or replaced after @p tick, in storage order
     * @details One pass down the pool's dense arrays (entities, components, stamps side by side), so a visit is handed its
     *          component without a lookup. @p visit must not add or remove a T.
     */
    template<typename T, typename Visit>
    void eachChangedSince(u32 tick, Visit&& visit) {
        auto* pool = getPool<T>();
        if (!pool || !tickAfter(pool->lastChangedTick(), tick)) return;
        const u32* stamps = pool->changeTicks();
        const auto& entities = pool->entities();
        auto& components = pool->components();
        for (usize i = 0, n = entities.size(); i < n; ++i) {
            if (tickAfter(stamps[i], tick)) visit(entities[i], components[i]);
        }
    }

    /**
     * @brief Calls @p visit(entity) for each component of any of the types @p Ts written, added or replaced after @p tick
     * @details eachChangedSince for whoever asks which entity and not what is written there: one pass, whatever the types.
     */
    template<typename... Ts, typename Visit>
    void eachEntityChangedSince(u32 tick, Visit&& visit) const {
        const SparseSetBase* const pools[] = {getPool<Ts>()...};
        for (const SparseSetBase* pool : pools) {
            if (!pool || !tickAfter(pool->lastChangedTick(), tick)) continue;
            const u32* stamps = pool->changeTicks();
            const auto& entities = pool->entities();
            for (usize i = 0, n = entities.size(); i < n; ++i) {
                if (tickAfter(stamps[i], tick)) visit(entities[i]);
            }
        }
    }

    /** @brief How many entities have a T. */
    template<typename T>
    usize countOf() const {
        const auto* pool = getPool<T>();
        return pool ? pool->size() : 0;
    }

    /** @brief The tick of the latest write, addition or removal of any T; 0 when there has been none. */
    template<typename T>
    u32 lastChangedTick() const {
        const auto* pool = getPool<T>();
        return pool ? pool->lastChangedTick() : 0;
    }

    /**
     * @brief Turns the change audit on or off. On, auditChanges() compares every auditable component with the copy it kept and
     *        reports each one whose bytes changed with no stamp to say so — a write some consumer will never see.
     * @details A check for tests and gates: it copies every component once per audit.
     */
    void setChangeAudit(bool enabled) {
        change_audit_ = enabled;
        audit_copies_.clear();
        audit_reported_.clear();
        if (enabled) auditChanges();
    }
    bool changeAuditEnabled() const { return change_audit_; }

    /**
     * @brief Compares, reports, and keeps a new copy. @return The unstamped writes found since the last call (0 while off).
     * @details Each component type is named in the log the first time one of its writes goes unstamped, with the entity; every
     *          one is counted. A type that can be neither copied as bytes nor compared is named once, at the first audit, as unchecked.
     */
    u32 auditChanges() {
        if (!change_audit_) return 0;
        u32 found = 0;
        if (audit_copies_.size() < pools_.size()) audit_copies_.resize(pools_.size());
        if (audit_reported_.size() < pools_.size()) audit_reported_.resize(pools_.size(), 0);
        for (usize id = 0; id < pools_.size(); ++id) {
            const auto& pool = pools_[id];
            if (!pool) continue;
            if (!pool->auditable()) {
                if (!audit_reported_[id]) {
                    audit_reported_[id] = 2;
                    ES_LOG_INFO("change audit: {} can be neither copied as bytes nor compared with ==, and is not checked", std::string(pool->typeName()));
                }
                continue;
            }
            auto& copy = audit_copies_[id];
            if (!copy.entities.empty() || copy.tick != 0) {
                struct Sink { Registry* self; usize id; Entity first = INVALID_ENTITY; };
                Sink sink{this, id};
                const u32 here = pool->auditCompare(copy, [](void* user, Entity entity) {
                    auto* s = static_cast<Sink*>(user);
                    if (s->first == INVALID_ENTITY) s->first = entity;
                }, &sink);
                if (here && audit_reported_[id] != 1) {
                    audit_reported_[id] = 1;
                    ES_LOG_WARN("change audit: {} was written without a stamp (entity {}, {} this frame) - a consumer of changes "
                                "will not see it", std::string(pool->typeName()), sink.first.index(), here);
                }
                found += here;
                audit_unstamped_total_ += here;
            }
            pool->auditKeep(copy, change_tick_);
        }
        // The copies were taken at this tick: a write from here on has to be stamped later than it to count as said.
        beginChangeRead();
        return found;
    }

    /** @brief Unstamped writes the audit has found since it was turned on. */
    u32 changeAuditTotal() const { return audit_unstamped_total_; }

    template<class... C> auto activeView() {
        return ActiveView<View<C...>, Registry>(view<C...>(), *this);
    }

    // =========================================================================
    // Entity Management
    // =========================================================================

    /** @brief Creates an entity, recycling destroyed ones first. */
    Entity create() {
        u32 index;
        while (!recycled_.empty()) {
            index = recycled_.front();
            recycled_.pop();
            if (index < entityValid_.size() && entityValid_[index]) {
                continue;
            }
            return activateIndex(index);
        }
        index = next_index_++;
        return activateIndex(index);
    }

    /**
     * @brief Creates multiple entities at once
     * @param count Number of entities to create
     * @return Vector containing all created entity IDs
     */
    std::vector<Entity> create(usize count) {
        std::vector<Entity> entities;
        entities.reserve(count);
        for (usize i = 0; i < count; ++i) {
            entities.push_back(create());
        }
        return entities;
    }

    /**
     * @brief Restores an entity at a specific index
     * @param index The entity index to restore
     * @return The newly created Entity, or INVALID_ENTITY if index is already alive
     */
    Entity restore(u32 index) {
        // Reject an out-of-range deserialized index before next_index_ moves.
        ES_VERIFY(index <= Entity::INDEX_MASK, return INVALID_ENTITY);
        if (index < entityValid_.size() && entityValid_[index]) {
            return INVALID_ENTITY;
        }

        if (index >= next_index_) {
            next_index_ = index + 1;
        }

        return activateIndex(index);
    }

    /** Internal subtree ownership. Components remain readable for callbacks,
     * but a pending entity cannot receive links or be reserved a second time. */
    bool reserveDestruction(Entity entity) {
        if (!valid(entity) || destruction_pending_[entity.index()]) return false;
        destruction_pending_[entity.index()] = 1;
        return true;
    }
    void releaseDestruction(Entity entity) {
        const u32 index = entity.index();
        // An old owner's finalizer can run after this slot was recycled and
        // reserved by a new owner. Only its original generation may clear it.
        if (index < destruction_pending_.size() && generations_[index] == entity.generation()) {
            destruction_pending_[index] = 0;
        }
    }
    bool destructionPending(Entity entity) const {
        const u32 index = entity.index();
        return index < destruction_pending_.size() && destruction_pending_[index]
            && generations_[index] == entity.generation();
    }

    /**
     * @brief Destroys an entity and removes all its components
     * @param entity The entity to destroy
     *
     * @details The entity ID is recycled for future use.
     *          All components attached to the entity are removed.
     */
    void destroy(Entity entity) {
        if (!valid(entity)) return;

        if (entity_changes_.readerCount()) {
            recordEntityChange(entity);
            child_of_.eachSource(entity, [this](Entity child) { recordEntityChange(child, ENTITY_CHANGE_SUBTREE); });
        }

        const u32 idx = entity.index();

        // Invalidate first so a re-entrant destroy from onDestroy cannot recycle the index twice.
        entityValid_[idx] = false;
        const bool hadDisabled = disabled_count_ != 0;
        if (disabled_[idx]) { disabled_[idx] = 0; --disabled_count_; }
        if (hadDisabled) ++activity_epoch_;

        // Signal handles re-entrant connect and disconnect, and the RAII Connection makes either teardown order safe.
        const u64 set = entitySetId();
        on_destroy_signal_.publishWhile([&] { return entitySetId() == set; }, entity);
        if (entitySetId() != set) return;
        // After the callbacks, which may still ask where the entity stood; before the slot can be handed to anyone else. Children
        // it leaves behind are roots now, composed under no parent: their world transforms are stale.
        if (child_of_.hasSources(entity)) {
            invalidateTransformComposition();
            child_of_.eachSource(entity, [this](Entity child) {
                if (valid(child)) remove<Parent>(child);
            });
        }
        const Entity parent = child_of_.target(entity);
        child_of_.onDestroy(entity);
        syncChildren(parent);

        component_masks_[idx].forEachSet([&](u32 bit) {
            if (bit < pools_.size() && pools_[bit]) {
                pools_[bit]->remove(entity);
                pools_[bit]->noteStructural(change_tick_);
                entity_changes_.stampComponentRemoval(bit);
            }
        });

        component_masks_[idx].reset();
        --entity_count_;
        // A slot on its last generation is RETIRED, not recycled: reusing it wraps
        // the counter to 1 and mints an id this slot already issued, which a caller
        // may hold and valid() would confirm. Costs index space, only where it aliases.
        if (generations_[idx] < Entity::GEN_MASK) {
            recycled_.push(idx);
        } else {
            ++retired_slots_;
            ES_LOG_TRACE("Retired entity slot {} (generation exhausted)", idx);
        }

        ES_LOG_TRACE("Destroyed entity raw={} (index={})", entity.raw, idx);
    }

    using DestroyCallback = std::function<void(Entity)>;

    /**
     * @brief Subscribe to entity destruction.
     * @return A Connection that keeps the callback; it may outlive the Registry.
     */
    [[nodiscard]] Connection onDestroy(DestroyCallback callback) {
        return sink(on_destroy_signal_).connect(std::move(callback));
    }

    /** Bulk clear resets entity generations without sending per-entity destruction events. */
    [[nodiscard]] Connection onClear(std::function<void()> callback) {
        return sink(on_clear_signal_).connect(std::move(callback));
    }

    /**
     * @brief Checks if an entity is currently valid
     * @param entity The entity to check
     * @return True if the entity exists and generation matches
     */
    bool valid(Entity entity) const {
        const u32 idx = entity.index();
        return idx < entityValid_.size() &&
               entityValid_[idx] &&
               generations_[idx] == entity.generation();
    }

    usize entityCount() const {
        return entity_count_;
    }

    /**
     * @brief The (ChildOf, parent) relation: each entity's parent, and each parent's children in order
     * @details The authority on the hierarchy. Edit it through setParent / destroyWithChildren / applySceneEntityOrder,
     *          which also keep the Parent and Children components that scripts and scene files read.
     */
    const ExclusiveRelation& childOf() const { return child_of_; }
    ExclusiveRelation& childOf() { return child_of_; }

    bool hasHierarchyChildren(Entity owner) const {
        return valid(owner) && (child_of_.hasSources(owner) || has<Children>(owner));
    }

    /** Keep the Children component in the exact order of the authoritative relation. */
    void syncChildren(Entity owner) {
        if (!valid(owner)) return;
        const auto count = child_of_.count(owner);
        auto* mirror = tryGet<Children>(owner);
        if (!mirror) {
            if (count == 0) return;
            mirror = &emplace<Children>(owner);
        }
        auto& children = mirror->entities;
        // A wide sibling list can reuse the relation's contiguous snapshot across edits.
        if (count >= 32) {
            const auto& order = child_of_.packedSources(owner);
            if (children != order) {
                children = order;
                markChanged<Children>(owner);
            }
            return;
        }
        bool changed = children.size() != count;
        if (changed) children.resize(count);
        usize index = 0;
        child_of_.eachSource(owner, [&](Entity child) {
            if (children[index] != child) {
                children[index] = child;
                changed = true;
            }
            ++index;
        });
        if (changed) markChanged<Children>(owner);
    }

    /**
     * @brief Slots permanently out of circulation, their generation spent.
     *
     * Zero for anything but sustained create/destroy on the same indices. Rising
     * steadily is the signal that churn is eating index space — the price paid so
     * a destroyed entity's handle can never come back as a live one.
     */
    u32 retiredSlots() const { return retired_slots_; }

    /**
     * @brief Executes a function for each valid entity
     * @tparam Func The callback type
     * @param func Callback receiving Entity
     */
    template<typename Func>
    void forEachEntity(Func&& func) const {
        for (u32 i = 0; i < entityValid_.size(); ++i) {
            if (entityValid_[i]) {
                func(Entity::make(i, generations_[i]));
            }
        }
    }

    // =========================================================================
    // Component Management
    // =========================================================================

    /** @brief Constructs a component in place. An invalid entity is fatal; an existing component is returned. */
    template<typename T, typename... Args>
    T& emplace(Entity entity, Args&&... args) {
        // An invalid entity would index component_masks_ out of bounds below (the
        // sentinel's index() is the mask), and there is no component to hand back.
        ES_VERIFY_FATAL(valid(entity), invalidEntityMessage("emplace", entity));
        auto& pool = assurePool<T>();
        auto& result = pool.emplace(entity, std::forward<Args>(args)...);
        component_masks_[entity.index()].set(componentTypeId<T>());
        pool.markChanged(entity, change_tick_);
        recordComponentChange<T>(entity);
        return result;
    }

    /** @brief Adds or replaces a component. */
    template<typename T, typename... Args>
    T& emplaceOrReplace(Entity entity, Args&&... args) {
        ES_VERIFY_FATAL(valid(entity), invalidEntityMessage("emplaceOrReplace", entity));
        auto& pool = assurePool<T>();

        if (pool.contains(entity)) {
            auto& comp = pool.get(entity);
            comp = T(std::forward<Args>(args)...);
            pool.markChanged(entity, change_tick_);
            recordComponentChange<T>(entity, ENTITY_CHANGE_REPLACED);
            return comp;
        }
        auto& result = pool.emplace(entity, std::forward<Args>(args)...);
        component_masks_[entity.index()].set(componentTypeId<T>());
        pool.markChanged(entity, change_tick_);
        recordComponentChange<T>(entity);
        return result;
    }

    /**
     * @brief Removes a component from an entity
     * @tparam T The component type to remove
     * @param entity The target entity
     *
     * @details No-op if the entity doesn't have the component.
     */
    template<typename T>
    void remove(Entity entity) {
        auto* pool = getPool<T>();
        if (pool && pool->contains(entity)) {
            pool->remove(entity);
            pool->noteStructural(change_tick_);
            recordComponentChange<T>(entity);
            const u32 idx = entity.index();
            if (idx < component_masks_.size()) {
                component_masks_[idx].clear(componentTypeId<T>());
            }
        }
    }

    /** @brief Returns a component that must exist; missing is fatal. See tryGet() and getOrEmplace(). */
    template<typename T>
    T& get(Entity entity) {
        auto* pool = getPool<T>();
        ES_VERIFY_FATAL(pool != nullptr, noPoolMessage(entity));
        return pool->get(entity);  // itself fatal on a non-member
    }

    /** @copydoc get() */
    template<typename T>
    const T& get(Entity entity) const {
        auto* pool = getPool<T>();
        ES_VERIFY_FATAL(pool != nullptr, noPoolMessage(entity));
        return pool->get(entity);
    }

    /**
     * @brief Tries to get a component from an entity
     * @tparam T The component type
     * @param entity The target entity
     * @return Pointer to the component, or nullptr if not found
     */
    template<typename T>
    T* tryGet(Entity entity) {
        auto* pool = getPool<T>();
        return pool ? pool->tryGet(entity) : nullptr;
    }

    /** @copydoc tryGet() */
    template<typename T>
    const T* tryGet(Entity entity) const {
        auto* pool = getPool<T>();
        return pool ? pool->tryGet(entity) : nullptr;
    }

    /** @brief Returns the component, constructing it if missing. */
    template<typename T, typename... Args>
    T& getOrEmplace(Entity entity, Args&&... args) {
        auto& pool = assurePool<T>();
        if (pool.contains(entity)) {
            return pool.get(entity);
        }
        ES_VERIFY_FATAL(valid(entity), invalidEntityMessage("getOrEmplace", entity));
        auto& result = pool.emplace(entity, std::forward<Args>(args)...);
        component_masks_[entity.index()].set(componentTypeId<T>());
        pool.markChanged(entity, change_tick_);
        recordComponentChange<T>(entity);
        return result;
    }

    /**
     * @brief Checks if an entity has a specific component
     * @tparam T The component type to check
     * @param entity The entity to check
     * @return True if the entity has the component
     */
    template<typename T>
    bool has(Entity entity) const {
        auto* pool = getPool<T>();
        return pool && pool->contains(entity);
    }

    /**
     * @brief Checks if an entity has all specified components
     * @tparam Ts The component types to check
     * @param entity The entity to check
     * @return True if the entity has all components
     */
    template<typename... Ts>
    bool hasAll(Entity entity) const {
        return (has<Ts>(entity) && ...);
    }

    /**
     * @brief Checks if an entity has any of the specified components
     * @tparam Ts The component types to check
     * @param entity The entity to check
     * @return True if the entity has at least one component
     */
    template<typename... Ts>
    bool hasAny(Entity entity) const {
        return (has<Ts>(entity) || ...);
    }

    // =========================================================================
    // View Query System
    // =========================================================================

    /**
     * @brief A view over entities with all of `Components`.
     * @code for (Entity e : registry.view<Position, Velocity>()) { ... } @endcode
     */
    template<typename... Components>
    View<Components...> view() {
        if constexpr (sizeof...(Components) == 1) {
            return View<Components...>(&assurePool<Components...>());
        } else {
            return View<Components...>(
                std::make_tuple(&assurePool<Components>()...));
        }
    }

    /** Borrows an existing pool for optional lookups. Reacquire the view if the pool is created later. */
    template<typename T>
    View<T> viewIfPresent() {
        return View<T>(getPool<T>());
    }

    // =========================================================================
    // Utility
    // =========================================================================

    /**
     * @brief Clears all entities and components
     * @details Resets the registry to its initial empty state.
     */
    void clear() {
        if (entity_reset_epoch_ < RESET_EPOCH_LIMIT) ++entity_reset_epoch_;
        recordEntityChange(INVALID_ENTITY, ENTITY_CHANGE_RESET);
        for (auto& pool : pools_) {
            if (pool) {
                pool->clear();
            }
        }
        entityValid_.clear();
        child_of_.clear();
        disabled_.clear();
        destruction_pending_.clear();
        inactive_.clear();
        activity_state_.clear();
        disabled_count_ = 0;
        ++activity_epoch_;
        generations_.clear();
        component_masks_.clear();
        while (!recycled_.empty()) recycled_.pop();
        next_index_ = 0;
        entity_count_ = 0;
        retired_slots_ = 0;
        audit_copies_.clear();
        entity_set_id_ = nextRevision();
        if (observed_entity_set_) *observed_entity_set_ = entity_set_id_;
        on_system_reset_.publish();
        on_clear_signal_.publish();
    }

    /**
     * @brief Reorder every pool to `order`, which is painter order within a layer.
     *
     * @details Unlisted entities keep relative order after listed ones; already ordered pools are untouched.
     */
    void applyEntityOrder(const Entity* order, usize count) {
        if (!order || count == 0) return;
        applyEntityRank(buildEntityRank(order, count));
    }

    /**
     * @brief Rank table (by Entity::index()) for an ordered entity list
     * @details Split out of {@link applyEntityOrder} so a caller that ranks other
     *          entity lists too — child lists, in applySceneEntityOrder — builds it
     *          once. Unlisted entities read {@link SparseSetBase::UNRANKED}.
     */
    std::vector<u32> buildEntityRank(const Entity* order, usize count) const {
        // entityValid_ spans every index ever activated (activateIndex grows it),
        // so it is the safe bound for a rank table keyed by Entity::index().
        std::vector<u32> rank(entityValid_.size(), SparseSetBase::UNRANKED);
        if (!order) return rank;
        u32 nextRank = 0;
        for (usize i = 0; i < count; ++i) {
            const u32 idx = order[i].index();
            if (idx >= rank.size()) continue;                     // never allocated here
            if (rank[idx] != SparseSetBase::UNRANKED) continue;   // duplicate: first wins
            rank[idx] = nextRank++;
        }
        return rank;
    }

    /** @brief Sum of pool versions: equal across two reads means no component moved (for raw-address holders). */
    double layoutEpoch() const {
        u64 sum = 0;
        for (const auto& pool : pools_) {
            if (pool) sum += pool->version();
        }
        return static_cast<double>(sum);
    }

    /** @brief Reorders every component pool by a rank table from buildEntityRank. */
    void applyEntityRank(const std::vector<u32>& rank) {
        for (auto& pool : pools_) {
            if (pool) pool->reorderBy(rank);
        }
    }

    /** @brief Call `func(Entity, Components&...)` for each entity with all of them. */
    template<typename... Components, typename Func>
    void each(Func&& func) {
        view<Components...>().each(std::forward<Func>(func));
    }

    /**
     * @brief each() without the per-call snapshot copy, for read-only passes.
     * @warning The callback must not emplace/remove the iterated component(s).
     */
    template<typename... Components, typename Func>
    void eachLive(Func&& func) {
        view<Components...>().eachLive(std::forward<Func>(func));
    }

    /** @brief Sort a component pool, which sets its iteration order. */
    template<typename T, typename Compare>
    void sort(Compare compare) {
        auto* pool = getPool<T>();
        if (!pool) return;

        const auto& components = pool->components();
        const usize n = components.size();
        if (n <= 1) return;

        std::vector<usize> perm(n);
        for (usize i = 0; i < n; ++i) perm[i] = i;

        std::sort(perm.begin(), perm.end(), [&](usize a, usize b) {
            return compare(components[a], components[b]);
        });
        // The entity, its component and its stamp move together.
        pool->permute(perm);
    }

    /** @brief The dense entity array of a pool, empty if none (never "everybody"). */
    template<typename T>
    std::span<const Entity> entitiesWith() const {
        const auto* pool = getPool<T>();
        if (pool == nullptr) return {};
        const std::vector<Entity>& dense = pool->entities();
        return std::span<const Entity>(dense.data(), dense.size());
    }

private:
    // The initial population shares the registry's ID. Replacements use the same unique-ID source.
    u64 instance_id_{nextRevision()};
    u64 entity_set_id_{instance_id_};
    // A system's weak reference follows a moved registry and expires on teardown.
    Shared<u64> observed_entity_set_;
    Weak<const u64> observeEntitySet() {
        if (!observed_entity_set_) observed_entity_set_ = makeShared<u64>(entity_set_id_);
        return observed_entity_set_;
    }

    // =========================================================================
    // Private Helpers
    // =========================================================================

    /**
     * @brief Gets or creates a component pool for type T
     * @tparam T The component type
     * @return Reference to the SparseSet for type T
     */
    template<typename T>
    SparseSet<T>& assurePool() {
        TypeId typeId = componentTypeId<T>();
        if (typeId >= pools_.size()) {
            pools_.resize(typeId + 1);
        }
        if (!pools_[typeId]) {
            pools_[typeId] = makeUnique<SparseSet<T>>();
        }
        return *static_cast<SparseSet<T>*>(pools_[typeId].get());
    }

    /**
     * @brief Gets an existing component pool (may return nullptr)
     * @tparam T The component type
     * @return Pointer to the SparseSet, or nullptr if not found
     */
    template<typename T>
    SparseSet<T>* getPool() {
        TypeId typeId = componentTypeId<T>();
        if (typeId >= pools_.size() || !pools_[typeId]) return nullptr;
        return static_cast<SparseSet<T>*>(pools_[typeId].get());
    }

    template<typename T>
    const SparseSet<T>* getPool() const {
        TypeId typeId = componentTypeId<T>();
        if (typeId >= pools_.size() || !pools_[typeId]) return nullptr;
        return static_cast<const SparseSet<T>*>(pools_[typeId].get());
    }

    /// Built only when a contract guard is about to abort; names what was asked.
    static std::string noPoolMessage(Entity entity) {
        return "Registry::get: no pool for this component type (entity "
               + std::to_string(entity.index()) + ":" + std::to_string(entity.generation())
               + "); use tryGet() when absence is expected";
    }
    static std::string invalidEntityMessage(const char* op, Entity entity) {
        return std::string("Registry::") + op + " on an invalid entity ("
               + std::to_string(entity.index()) + ":" + std::to_string(entity.generation()) + ")";
    }

    /**
     * @brief Activates an entity index: resizes arrays, bumps generation, returns packed Entity
     */
    Entity activateIndex(u32 index) {
        // Refuse an index past the field before mutating: masking would alias a live slot, and restore() passes loaded
        // indices here.
        if (index > Entity::INDEX_MASK) {
            ES_LOG_ERROR("Registry: entity index space exhausted ({} slots, {} retired to "
                         "generation wrap); create() returns an invalid entity from here on",
                         static_cast<u32>(Entity::INDEX_MASK) + 1u, retired_slots_);
            return INVALID_ENTITY;
        }
        if (index >= entityValid_.size()) {
            entityValid_.resize(index + 1, false);
            disabled_.resize(index + 1, 0);
            destruction_pending_.resize(index + 1, 0);
            generations_.resize(index + 1, 0);
            component_masks_.resize(index + 1);
        }
        entityValid_[index] = true;
        disabled_[index] = 0;
        destruction_pending_[index] = 0;
        if (disabled_count_) ++activity_epoch_;
        generations_[index] = (generations_[index] + 1) & Entity::GEN_MASK;
        if (generations_[index] == 0) generations_[index] = 1;
        component_masks_[index].reset();
        ++entity_count_;
        const auto entity = Entity::make(index, generations_[index]);
        recordEntityChange(entity);
        return entity;
    }

    // =========================================================================
    // Data Members
    // =========================================================================

    std::vector<u8> entityValid_;
    ExclusiveRelation child_of_;
    EntityChangeJournal entity_changes_;
    static constexpr u64 RESET_EPOCH_LIMIT = (u64{1} << 53) - 1;
    u64 entity_reset_epoch_ = 0;

    template<typename T>
    void recordComponentChange(Entity entity, u32 flags = 0) {
        if constexpr (std::is_same_v<T, Parent>) flags |= ENTITY_CHANGE_SUBTREE;
        if constexpr (std::is_same_v<T, Parent> || std::is_same_v<T, Children>) {
            if (disabled_count_) ++activity_epoch_;
        }
        recordEntityChange(entity, flags, componentTypeId<T>());
    }
    std::vector<u8> disabled_;
    usize disabled_count_ = 0;
    u32 activity_epoch_ = 1;
    mutable u32 resolved_activity_epoch_ = 0;
    mutable u32 resolved_child_of_epoch_ = 0;
    mutable std::vector<u8> inactive_, activity_state_;
    mutable std::vector<u32> activity_path_;

    void ensureActivity() const {
        // A link edited through the relation itself, not setParent, moves its epoch rather than this one.
        if (resolved_activity_epoch_ == activity_epoch_ && resolved_child_of_epoch_ == child_of_.epoch()) return;
        inactive_.assign(entityValid_.size(), 0);
        activity_state_.assign(entityValid_.size(), 0);
        // Each entity is resolved once, iteratively: deep chains do not recurse
        // or repeatedly walk their ancestors. O(entities + parent links).
        for (usize start = 0; start < entityValid_.size(); ++start) {
            if (!entityValid_[start] || activity_state_[start] == 2) continue;
            activity_path_.clear();
            u32 at = static_cast<u32>(start);
            bool off = false;
            for (;;) {
                if (activity_state_[at] == 2) { off = inactive_[at] != 0; break; }
                if (activity_state_[at] == 1) { off = true; break; }
                activity_state_[at] = 1;
                activity_path_.push_back(at);
                if (disabled_[at]) { off = true; break; }
                const Entity parent = child_of_.target(Entity::make(at, generations_[at]));
                if (!parent.isValid()) break;
                at = parent.index();
            }
            for (u32 index : activity_path_) {
                inactive_[index] = off ? 1 : 0;
                activity_state_[index] = 2;
            }
        }
        resolved_activity_epoch_ = activity_epoch_;
        resolved_child_of_epoch_ = child_of_.epoch();
    }
    std::vector<u32> generations_;
    std::vector<ComponentMask> component_masks_;
    std::queue<u32> recycled_;      ///< Recycled entity indices
    /// Slots taken out of circulation because their generation ran out. Counted
    /// rather than stored: nothing may hand them out again, so the only use for
    /// them is telling an operator that churn is consuming index space.
    u32 retired_slots_ = 0;
    u32 next_index_ = 0;            ///< Next fresh entity index
    usize entity_count_ = 0;

    /** @brief Type-erased component pools indexed by TypeId */
    std::vector<Unique<SparseSetBase>> pools_;

    /// The tick a write is stamped with (see beginChangeRead). Starts at 1: 0 is "never written".
    u32 change_tick_ = 1;
    bool change_audit_ = false;
    std::vector<SparseSetBase::AuditCopy> audit_copies_;
    std::vector<u8> audit_reported_;
    u32 audit_unstamped_total_ = 0;

    Signal<void(Entity)> on_destroy_signal_;
    // Built-in stores have released the old population when public onClear observers run.
    friend class RegistrySystem;
    Signal<void()> on_system_reset_;
    Signal<void()> on_clear_signal_;
    // Indexed by the canonical entity slot/generation. Grow during activation,
    // never allocate one hash node per teardown or a whole-world array on the
    // first deletion. Recycled slots start unreserved.
    std::vector<u8> destruction_pending_;
};

}  // namespace esengine::ecs
