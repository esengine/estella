// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotLinked.cpp
 * @brief   Where a module linked into the app registers itself.
 *
 * The generated link unit calls this from a load-time constructor, before any
 * script runs. Its own translation unit, so a static library pulls it in only
 * when an app references it.
 */
#include "esengine/aot/AotModule.hpp"

namespace esengine::aot {

LinkedModule& linkedModule() {
    static LinkedModule linked;
    return linked;
}

}  // namespace esengine::aot

extern "C" void es_aot_register_linked(const std::uint64_t* hash, const EsSystemDecl* systems,
                                       const std::uint32_t* count, std::uint32_t (*contractLo)(),
                                       std::uint32_t (*contractHi)()) {
    esengine::aot::linkedModule() = {hash, systems, count, contractLo, contractHi, nullptr, nullptr, nullptr};
}

// After es_aot_register_linked, by a module whose systems may throw: what takes the throw a call ended in.
// After es_aot_register_linked, by a module whose systems append records: what lets a buffer they grew go.
extern "C" void es_aot_register_records(void (*recordsFree)(es_addr_t)) {
    esengine::aot::linkedModule().recordsFree = recordsFree;
}

extern "C" void es_aot_register_thrown(int (*takeThrown)(), std::uint32_t (*thrownField)()) {
    esengine::aot::linkedModule().takeThrown = takeThrown;
    esengine::aot::linkedModule().thrownField = thrownField;
}
