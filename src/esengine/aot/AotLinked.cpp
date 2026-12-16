// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotLinked.cpp
 * @brief   Where a module linked into the app registers itself.
 *
 * @details The generated link unit (compiler `CModule.link`) calls this from a
 *          load-time constructor, before any script runs, with the symbols a
 *          loadable library would have exported. Its own translation unit, so a
 *          static library pulls it in exactly when an app references it.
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
    esengine::aot::linkedModule() = {hash, systems, count, contractLo, contractHi};
}
