// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once
/**
 * @file    TestProbeBindings.hpp
 * @brief   Adapters that exist only to let a driver run an experiment.
 * @details Kept out of `ENGINE_BINDING_HEADERS`: the header tool ignores `#ifdef`,
 *          so a test adapter declared there would reach the native API surface.
 */
#include "../core/Types.hpp"

#ifdef ES_ENABLE_TEST_PROBES

namespace esengine {
namespace ecs { class Registry; }

/**
 * @brief Ready the shader programs a set of entities will need, drawing none.
 * @details Derives from live entities what engine_prepareMeshPrograms derives from
 *          a cell document, so a test can compare the two. Writes 13 words to @p outPtr.
 */
void engine_prewarmMeshVariants(ecs::Registry& registry, u32 entitiesPtr, u32 count, u32 outPtr);

}  // namespace esengine

#endif
