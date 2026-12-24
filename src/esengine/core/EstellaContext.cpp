// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    EstellaContext.cpp
 * @brief   EstellaContext subsystem wiring and lifecycle.
 */

#include "EstellaContext.hpp"
#include "Log.hpp"

#ifdef ES_PLATFORM_WEB
#include "../renderer/rhi/GLDevice.hpp"
#endif
#include "../renderer/frame/RenderContext.hpp"
#include "../renderer/frame/RenderFrame.hpp"
#include "../renderer/draw/ImmediateDraw.hpp"
#include "../renderer/draw/CustomGeometry.hpp"
#include "../renderer/plugins/SpritePlugin.hpp"
#include "../renderer/plugins/UIElementPlugin.hpp"
#ifdef ES_ENABLE_BITMAP_TEXT
#include "../renderer/plugins/TextPlugin.hpp"
#endif
#include "../renderer/plugins/ShapePlugin.hpp"
#include "../renderer/plugins/MeshPlugin.hpp"
// Included directly: the core registers it even when particles are compiled out.
#include "RandomSource.hpp"
#ifdef ES_ENABLE_PARTICLES
#include "../renderer/plugins/ParticlePlugin.hpp"
#include "../particle/ParticleWorlds.hpp"
#endif
#include "../renderer/plugins/TrailPlugin.hpp"
#include "../trail/TrailSystem.hpp"
#include "../traffic/PathTraffic.hpp"
#include "../springbone/SpringBoneWorlds.hpp"
#ifdef ES_ENABLE_TILEMAP
#include "../renderer/plugins/TilemapRenderPlugin.hpp"
#include "../tilemap/TilemapWorlds.hpp"
#endif
#include "../resource/ResourceManager.hpp"
#include "../ecs/TransformSystem.hpp"
#include "../ui/UISystem.hpp"
#include "../animation/TweenSystem.hpp"

#ifdef ES_PLATFORM_WEB
#include <emscripten/html5.h>
#endif

namespace esengine {

EstellaContext::EstellaContext() {
    registerLogicSystems();
}

void EstellaContext::registerLogicSystems() {
    // UISystem stands for the whole set.
    if (services_.getService<ecs::UISystem>()) return;
    // First: a consumer takes its stream at registration, so the seed has to be
    // final before anyone asks. A seed the SDK set before this context existed wins.
    auto randomSource = makeUnique<RandomSource>();
    if (u32 pending = 0; takePendingRandomSeed(pending)) randomSource->reseed(pending);
    services_.registerOwned<RandomSource>(std::move(randomSource));
#ifdef ES_ENABLE_PARTICLES
    services_.registerOwned<particle::ParticleWorlds>(makeUnique<particle::ParticleWorlds>(*services_.getService<RandomSource>()));
#endif
    services_.registerOwned(makeUnique<ecs::RegistrySystems<trail::TrailSystem>>());
    services_.registerOwned(makeUnique<ecs::RegistrySystems<traffic::PathTraffic>>());
    services_.registerOwned(makeUnique<springbone::SpringBoneWorlds>());


    services_.registerOwned<ecs::TransformSystem>(makeUnique<ecs::TransformSystem>());
    services_.registerOwned<ecs::UISystem>(makeUnique<ecs::UISystem>());
    services_.registerOwned<animation::TweenSystem>(makeUnique<animation::TweenSystem>());
#ifdef ES_ENABLE_TILEMAP
    // Here, not with the renderer, so maps loaded by headless tooling survive a later init().
    services_.registerOwned<tilemap::TilemapWorlds>(makeUnique<tilemap::TilemapWorlds>());
#endif
}

EstellaContext::~EstellaContext() {
    shutdown();
    render_thread_.stop();
}

#ifdef ES_PLATFORM_WEB
bool EstellaContext::init(int webglContextHandle) {
    return init(webglContextHandle, false);
}

bool EstellaContext::init(int webglContextHandle, bool ownsContext) {
    if (state_.initialized) {
        ES_LOG_WARN("EstellaContext already initialized");
        return true;
    }

    EMSCRIPTEN_RESULT result = emscripten_webgl_make_context_current(
        static_cast<EMSCRIPTEN_WEBGL_CONTEXT_HANDLE>(webglContextHandle));
    if (result != EMSCRIPTEN_RESULT_SUCCESS) {
        ES_LOG_ERROR("Failed to make WebGL context current: {}", result);
        return false;
    }

    state_.webgl_context = webglContextHandle;
    state_.owns_webgl_context = ownsContext;

    initSubsystems(makeUnique<GLDevice>());
    return true;
}
#endif  // ES_PLATFORM_WEB

bool EstellaContext::init(Unique<GfxDevice> device) {
    if (state_.initialized) {
        ES_LOG_WARN("EstellaContext already initialized");
        return true;
    }
    if (!device) {
        ES_LOG_ERROR("EstellaContext::init: no device");
        return false;
    }
    initSubsystems(std::move(device));
    return true;
}

void EstellaContext::initSubsystems(Unique<GfxDevice> gfxDevice) {
    auto* gfxDevicePtr = gfxDevice.get();

    // Logged whether or not anything above the engine listens: a loss nobody
    // recorded is a black screen with no explanation.
    gfxDevicePtr->setDeviceLostHandler([](const GfxDeviceLostInfo& info) {
        ES_LOG_ERROR("{}", gfxFormatDeviceLost(info));
    });

    services_.registerOwned<GfxDevice>(std::move(gfxDevice));

    auto resourceManager = makeUnique<resource::ResourceManager>();
    resourceManager->init(*gfxDevicePtr);
    services_.registerOwned<resource::ResourceManager>(std::move(resourceManager));

    auto renderContext = makeUnique<RenderContext>(*gfxDevicePtr);
    renderContext->init();
    // Materials name their textures by resource handle and resolve them per draw,
    // so the store needs the manager that owns the pool.
    renderContext->materials().setResourceManager(services_.getService<resource::ResourceManager>());
    services_.registerOwned<RenderContext>(std::move(renderContext));

    registerLogicSystems();

    auto* rm = services_.getService<resource::ResourceManager>();
    auto* rc = services_.getService<RenderContext>();
    auto immediateDraw = makeUnique<ImmediateDraw>(*gfxDevicePtr, *rc, *rm);
    immediateDraw->init();
    auto* immediateDrawPtr = immediateDraw.get();
    services_.registerOwned<ImmediateDraw>(std::move(immediateDraw));

    services_.registerOwned<GeometryManager>(makeUnique<GeometryManager>());

    auto renderFrame = makeUnique<RenderFrame>(*gfxDevicePtr, *rc, *rm);
    renderFrame->setPresentedOverlayDraw(immediateDrawPtr);
    renderFrame->addPlugin(std::make_unique<SpritePlugin>());
    renderFrame->addPlugin(std::make_unique<UIElementPlugin>());
#ifdef ES_ENABLE_BITMAP_TEXT
    renderFrame->addPlugin(std::make_unique<TextPlugin>());
#endif
    renderFrame->addPlugin(std::make_unique<ShapePlugin>());
    renderFrame->addPlugin(std::make_unique<MeshPlugin>());
    renderFrame->addPlugin(makeUnique<TrailPlugin>(services_.require<ecs::RegistrySystems<trail::TrailSystem>>()));

#ifdef ES_ENABLE_TILEMAP
    {
        auto tilemapPlugin = std::make_unique<TilemapRenderPlugin>();
        tilemapPlugin->setTilemapWorlds(services_.getService<tilemap::TilemapWorlds>());
        renderFrame->setTilemapWorlds(services_.getService<tilemap::TilemapWorlds>());
        renderFrame->addPlugin(std::move(tilemapPlugin));
    }
#endif
#ifdef ES_ENABLE_PARTICLES
    {
        auto particlePlugin = std::make_unique<ParticlePlugin>();
        particlePlugin->setWorlds(services_.getService<particle::ParticleWorlds>());
        renderFrame->addPlugin(std::move(particlePlugin));
    }
#endif

    renderFrame->init(state_.viewport_width, state_.viewport_height);
    services_.registerOwned<RenderFrame>(std::move(renderFrame));

#ifdef ES_ENABLE_POSTPROCESS
    // Borrowed from RenderFrame so the postprocess_* bindings use its pipeline
    // instead of lazily creating a second one RenderFrame::begin cannot see.
    if (auto* pp = services_.getService<RenderFrame>()->postProcess()) {
        services_.registerService<PostProcessPipeline>(pp);
    }
#endif

    state_.initialized = true;

    RenderPassDesc initPass{};
    initPass.clearColor = true;
    initPass.clearDepth = true;
    initPass.clearColorValue[0] = state_.clear_color.r;
    initPass.clearColorValue[1] = state_.clear_color.g;
    initPass.clearColorValue[2] = state_.clear_color.b;
    initPass.clearColorValue[3] = state_.clear_color.a;
    gfxDevicePtr->beginRenderPass(initPass);
    gfxDevicePtr->endRenderPass();
    // A pass and its swapchain image never outlive their task: a browser expires
    // the texture at the end of the task that acquired it, so a later frame would
    // submit a destroyed texture.
    gfxDevicePtr->endFrame();

    ES_LOG_INFO("EstellaContext initialized");
}

void EstellaContext::shutdown() {
    if (render_thread_.enabled() && !render_thread_.isOwner()) {
        render_thread_.invoke([this] { shutdown(); });
        render_thread_.stop();
        return;
    }
    if (!state_.initialized) return;

#ifdef ES_PLATFORM_WEB
    const auto webglCtx = static_cast<EMSCRIPTEN_WEBGL_CONTEXT_HANDLE>(state_.webgl_context);
    const bool ownsWebglContext = state_.owns_webgl_context;
    const auto previousContext = emscripten_webgl_get_current_context();
    // GL object deletion uses the current context, including subsystem destructors.
    // Another engine instance may have made its own context current since our init.
    if (webglCtx > 0 && previousContext != webglCtx) {
        emscripten_webgl_make_context_current(webglCtx);
    }
#endif

    if (auto* rf = tryGet<RenderFrame>()) rf->shutdown();
    if (auto* id = tryGet<ImmediateDraw>()) id->shutdown();
    if (auto* rc = tryGet<RenderContext>()) rc->shutdown();
    if (auto* rm = tryGet<resource::ResourceManager>()) rm->shutdown();

    services_.clear();
    state_ = EngineState{};

#ifdef ES_PLATFORM_WEB
    if (webglCtx > 0 && ownsWebglContext) {
        emscripten_webgl_destroy_context(webglCtx);
    }
    if (webglCtx > 0 && previousContext != webglCtx) {
        emscripten_webgl_make_context_current(previousContext);
    }
#endif

    ES_LOG_INFO("EstellaContext shutdown");
}

}  // namespace esengine
