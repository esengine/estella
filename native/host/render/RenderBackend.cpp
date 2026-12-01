// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderBackend.cpp
 * @brief   Which graphics API a native host draws through (see RenderBackend.hpp).
 */
#include "RenderBackend.hpp"

#include "../Host.hpp"
#include "../PackagedConfig.hpp"

namespace eshost {

const char* graphicsApiName(GraphicsApi api) { return api == GraphicsApi::GLES ? "gles" : "webgpu"; }

bool graphicsApiBuilt(GraphicsApi api) {
#if defined(ES_NATIVE_GLES)
    return true;
#else
    return api == GraphicsApi::WebGPU;
#endif
}

GraphicsApi chooseGraphicsApi(Platform& platform, std::string_view packagedConfig) {
    const auto named = [](std::string_view name, GraphicsApi& out) {
        if (name == "gles") { out = GraphicsApi::GLES; return true; }
        if (name == "webgpu" || name == "vulkan") { out = GraphicsApi::WebGPU; return true; }
        return false;
    };
    GraphicsApi chosen = platform.defaultGraphicsApi();
    GraphicsApi asked = chosen;
    if (named(packagedConfigNativeGraphics(packagedConfig), asked)) chosen = asked;
    if (named(platform.graphicsOverride(), asked)) chosen = asked;
    return graphicsApiBuilt(chosen) ? chosen : GraphicsApi::WebGPU;
}

}  // namespace eshost
