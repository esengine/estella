// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ESEngine.hpp
 * @brief   Umbrella header that includes the engine's public API.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

// Core
#include "core/Types.hpp"
#include "core/Log.hpp"
#include "core/EstellaContext.hpp"

// Math
#include "math/Math.hpp"

// Resource
#include "resource/Handle.hpp"

// ECS
#include "ecs/Entity.hpp"
#include "ecs/Component.hpp"
#include "ecs/System.hpp"
#include "ecs/SparseSet.hpp"
#include "ecs/View.hpp"
#include "ecs/Registry.hpp"
#include "ecs/TransformSystem.hpp"

// Renderer
#include "./renderer/rhi/Buffer.hpp"
#include "./renderer/rhi/Shader.hpp"
#include "./renderer/rhi/Texture.hpp"

// =============================================================================
// Version Information
// =============================================================================

#define ESENGINE_VERSION_MAJOR 0
#define ESENGINE_VERSION_MINOR 1
#define ESENGINE_VERSION_PATCH 0
#define ESENGINE_VERSION_STRING "0.1.0"

/**
 * A project-unique marker compiled into the runtime binary, so a shipped
 * build's origin can be verified with `strings esengine.wasm`. Do not remove
 * or alter it.
 */
#define ESENGINE_BUILD_PROVENANCE "estella-build:9abbd5b4-06f3-47df-b968-826763c6879a"

