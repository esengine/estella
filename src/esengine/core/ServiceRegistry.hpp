// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ServiceRegistry.hpp
 * @brief   Typed service locator for engine subsystems, owned or borrowed.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "Types.hpp"
#include "Log.hpp"

#include <unordered_map>
#include <vector>

namespace esengine {

// =============================================================================
// ServiceRegistry Class
// =============================================================================

/** registerService borrows (the caller keeps ownership); registerOwned hands ownership over. */
class ServiceRegistry {
public:
    ServiceRegistry() = default;
    ~ServiceRegistry() { clear(); }

    ServiceRegistry(const ServiceRegistry&) = delete;
    ServiceRegistry& operator=(const ServiceRegistry&) = delete;
    ServiceRegistry(ServiceRegistry&&) noexcept = default;
    ServiceRegistry& operator=(ServiceRegistry&&) noexcept = default;

    template<typename T>
    void registerService(T* service) {
        TypeId id = serviceTypeId<T>();
        ES_ASSERT(services_.find(id) == services_.end(),
                  "Service already registered, use removeService first");
        services_[id] = static_cast<void*>(service);
    }

    template<typename T>
    void registerOwned(Unique<T> service) {
        TypeId id = serviceTypeId<T>();
        ES_ASSERT(services_.find(id) == services_.end(),
                  "Service already registered, use removeService first");
        T* raw = service.get();
        services_[id] = static_cast<void*>(raw);

        auto deleter = [](void* ptr) {
            delete static_cast<T*>(ptr);
        };
        owned_.push_back({service.release(), deleter});
    }

    /** Null when not registered. */
    template<typename T>
    T* getService() {
        auto it = services_.find(serviceTypeId<T>());
        if (it == services_.end()) return nullptr;
        return static_cast<T*>(it->second);
    }

    template<typename T>
    T& require() {
        T* svc = getService<T>();
        // No safe T& exists for a missing service: *nullptr is silent wasm
        // address-0 corruption, not a fault, so abort with a diagnostic.
        ES_VERIFY_FATAL(svc != nullptr, "Required service not registered");
        return *svc;
    }

    /** Unregisters the service and destroys it if the registry owns it. */
    template<typename T>
    void removeService() {
        TypeId id = serviceTypeId<T>();
        auto it = services_.find(id);
        if (it == services_.end()) return;

        void* ptr = it->second;
        services_.erase(it);

        for (auto oit = owned_.begin(); oit != owned_.end(); ++oit) {
            if (oit->ptr == ptr) {
                oit->deleter(oit->ptr);
                owned_.erase(oit);
                return;
            }
        }
    }

    /** Destroys owned services in reverse registration order. */
    void clear() {
        for (auto it = owned_.rbegin(); it != owned_.rend(); ++it) {
            it->deleter(it->ptr);
        }
        owned_.clear();
        services_.clear();
    }

private:
    struct OwnedEntry {
        void* ptr;
        void (*deleter)(void*);
    };

    std::unordered_map<TypeId, void*> services_;
    std::vector<OwnedEntry> owned_;
};

}  // namespace esengine
