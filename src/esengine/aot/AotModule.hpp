// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotModule.hpp
 * @brief   A built module of compiled systems, opened by a host that links.
 *
 * The declaration table comes from the artifact itself, not a manifest beside
 * it. `open` refuses a module that disagrees about the engine or the address
 * width: other offsets read a different field rather than a wrong value.
 */
#pragma once

#include <cstdint>
#include <cstring>
#include <span>
#include <string>
#include <utility>

#include "esengine/aot/AotHost.hpp"
#include "esengine/core/DynamicLibrary.hpp"

namespace esengine::aot {

/**
 * A module linked into the app rather than loaded: iOS may not load code it did
 * not ship signed. Its link unit hands the symbols a library would export to
 * `es_aot_register_linked` at load time.
 */
struct LinkedModule {
    const std::uint64_t* hash = nullptr;
    const EsSystemDecl* systems = nullptr;
    const std::uint32_t* count = nullptr;
    std::uint32_t (*contractLo)() = nullptr;
    std::uint32_t (*contractHi)() = nullptr;
    /** A module whose systems may throw registers these too (es_aot_register_thrown). */
    int (*takeThrown)() = nullptr;
    std::uint32_t (*thrownField)() = nullptr;
    /** And one whose systems append records, what lets a buffer they grew go (es_aot_register_records). */
    void (*recordsFree)(es_addr_t) = nullptr;
};

/** What a call threw: 0 nothing, 1 a field of undefined read, 2 one written; the field's number in throwNames. */
struct Thrown {
    int kind = 0;
    std::uint32_t field = 0;
};

/** Empty until a link unit registers it. */
LinkedModule& linkedModule();

/** The module path a packaged config gives for the linked module. */
inline constexpr const char* LINKED_MODULE = "@linked";

class Module {
public:
    Module() = default;
    ~Module() { close(); }
    Module(const Module&) = delete;
    Module& operator=(const Module&) = delete;
    Module(Module&& other) noexcept { *this = std::move(other); }
    Module& operator=(Module&& other) noexcept {
        if (this != &other) {
            close();
            handle_ = std::exchange(other.handle_, nullptr);
            linked_ = std::exchange(other.linked_, false);
            systems_ = std::exchange(other.systems_, {});
            contract_ = std::exchange(other.contract_, 0);
            takeThrown_ = std::exchange(other.takeThrown_, nullptr);
            thrownField_ = std::exchange(other.thrownField_, nullptr);
            recordsFree_ = std::exchange(other.recordsFree_, nullptr);
        }
        return *this;
    }

    /**
     * Checks the module's hash against `expected` (see `abiHash`). `why` is
     * filled on every false, since each failure wants a different fix.
     */
    bool open(const char* path, std::uint64_t expected, std::string* why = nullptr) {
        const auto fail = [why](const char* msg) { if (why != nullptr) *why = msg; return false; };
        if (path != nullptr && std::strcmp(path, LINKED_MODULE) == 0) return openLinked_(expected, why);
        Module next;
        next.handle_ = core::openLibrary(path);
        if (next.handle_ == nullptr) return fail("the platform could not load it");

        const auto* hash = static_cast<const std::uint64_t*>(core::librarySymbol(next.handle_, "es_abi_hash"));
        const auto* count = static_cast<const std::uint32_t*>(core::librarySymbol(next.handle_, "es_system_count"));
        const auto* decls = static_cast<const EsSystemDecl*>(core::librarySymbol(next.handle_, "es_systems"));
        if (hash == nullptr || count == nullptr || decls == nullptr) {
            // A wasm module is built without the declaration table on purpose.
            return fail("it carries no declaration table — built for a host that shares memory?");
        }
        if (*hash != expected) {
            return fail("it was built against a different engine or address width");
        }
        next.systems_ = std::span<const EsSystemDecl>(decls, *count);
        next.contract_ = next.readContract_();
        // Present only where a system may throw.
        next.takeThrown_ = reinterpret_cast<int (*)()>(core::librarySymbol(next.handle_, "es_take_thrown"));
        next.thrownField_ = reinterpret_cast<std::uint32_t (*)()>(core::librarySymbol(next.handle_, "es_thrown_field_id"));
        // Present only where a system appends records.
        next.recordsFree_ = reinterpret_cast<void (*)(es_addr_t)>(core::librarySymbol(next.handle_, "es_records_free"));
        // A failed load leaves the current module and its library alive.
        *this = std::move(next);
        return true;
    }

    /**
     * Which build this module is, compared against the sidecar beside it. Zero
     * means "cannot say", never "paired".
     */
    std::uint64_t contract() const { return contract_; }

    bool isOpen() const { return handle_ != nullptr || linked_; }

    std::span<const EsSystemDecl> systems() const { return systems_; }

    /** What lets a record buffer a system grew go, or null for a module whose systems append none. */
    void (*recordsFree() const)(es_addr_t) { return recordsFree_; }

    /** What the last call threw, taken so the next starts clear; nothing where no system of it may throw. */
    Thrown takeThrown() const {
        if (takeThrown_ == nullptr) return {};
        const int kind = takeThrown_();
        return kind == 0 ? Thrown{} : Thrown{kind, thrownField_ != nullptr ? thrownField_() : 0u};
    }

    const EsSystemDecl* find(const char* name) const {
        for (const auto& decl : systems_) {
            if (decl.name != nullptr && std::strcmp(decl.name, name) == 0) return &decl;
        }
        return nullptr;
    }

    void close() {
        // The declarations live in the library, so they go with it.
        systems_ = {};
        contract_ = 0;
        takeThrown_ = nullptr;
        thrownField_ = nullptr;
        recordsFree_ = nullptr;
        linked_ = false;
        core::closeLibrary(handle_);
        handle_ = nullptr;
    }

private:
    bool openLinked_(std::uint64_t expected, std::string* why) {
        const auto fail = [why](const char* msg) { if (why != nullptr) *why = msg; return false; };
        const LinkedModule& linked = linkedModule();
        if (linked.hash == nullptr || linked.systems == nullptr || linked.count == nullptr) {
            return fail("no module was linked into this app");
        }
        if (*linked.hash != expected) return fail("it was built against a different engine or address width");
        Module next;
        next.linked_ = true;
        next.systems_ = std::span<const EsSystemDecl>(linked.systems, *linked.count);
        next.contract_ = linked.contractLo != nullptr && linked.contractHi != nullptr
            ? (static_cast<std::uint64_t>(linked.contractHi()) << 32) | linked.contractLo() : 0;
        next.takeThrown_ = linked.takeThrown;
        next.thrownField_ = linked.thrownField;
        next.recordsFree_ = linked.recordsFree;
        *this = std::move(next);
        return true;
    }

    /**
     * Two functions rather than a constant: a module that shares the engine's
     * memory may carry no data section. Absent means a module built before
     * pairing existed.
     */
    std::uint64_t readContract_() const {
        using Half = std::uint32_t (*)();
        auto* lo = reinterpret_cast<Half>(core::librarySymbol(handle_, "es_module_contract_lo"));
        auto* hi = reinterpret_cast<Half>(core::librarySymbol(handle_, "es_module_contract_hi"));
        if (lo == nullptr || hi == nullptr) return 0;
        return (static_cast<std::uint64_t>(hi()) << 32) | lo();
    }

    void* handle_ = nullptr;
    bool linked_ = false;
    std::span<const EsSystemDecl> systems_{};
    std::uint64_t contract_ = 0;
    int (*takeThrown_)() = nullptr;
    std::uint32_t (*thrownField_)() = nullptr;
    void (*recordsFree_)(es_addr_t) = nullptr;
};

}  // namespace esengine::aot
