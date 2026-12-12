// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderContext.cpp
 * @brief   Rendering context implementation
 *
 * @author  ESEngine Team
 * @date    2026
 *
 * @copyright Copyright (c) 2026 ESEngine Team
 *            Licensed under the Apache License, Version 2.0.
 */

#include "./RenderContext.hpp"
#include "./RippleNormals.hpp"
#include "../rhi/GfxDevice.hpp"
#include "./FrameConstants.hpp"
#include "../RenderOrigin.hpp"
#include "../draw/DrawParams.hpp"
#include "../store/SkinConstants.hpp"
#include "../store/PlanarConstants.hpp"
#include "../store/ClipConstants.hpp"
#include "../store/InstanceConstants.hpp"
#include "../store/ProbeConstants.hpp"
#include "../../core/Log.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

#include <glm/gtc/type_ptr.hpp>

namespace esengine {

RenderContext::RenderContext(GfxDevice& device)
    : device_(device) {
}

RenderContext::~RenderContext() {
    if (initialized_) {
        shutdown();
    }
}

void RenderContext::init() {
    if (initialized_) {
        ES_LOG_WARN("RenderContext already initialized");
        return;
    }

    device_.init();
    initDefaultTextures();
    initFrameUbo();
    materials_.setDevice(&device_);
    materials_.setBuiltinDefaults(whiteTexture_, blackTexture_, flatNormalTexture_, ripplesTexture_);
    materials_.setBuiltinDefaultArrays(whiteArrayTexture_, blackArrayTexture_, flatNormalArrayTexture_);
    lights_.setDevice(&device_);

    initialized_ = true;
}

void RenderContext::shutdown() {
    if (!initialized_) {
        return;
    }

    dynamicGI_.clear();
    for (TextureHandle* tex : {&whiteTexture_, &blackTexture_, &flatNormalTexture_, &ripplesTexture_, &whiteArrayTexture_,
                             &blackArrayTexture_, &flatNormalArrayTexture_}) {
        if (*tex != TextureHandle::Invalid) {
            device_.deleteTexture(*tex);
            *tex = TextureHandle::Invalid;
        }
    }

    if (frameUbo_ != BufferHandle::Invalid) {
        device_.deleteBuffer(frameUbo_);
        frameUbo_ = BufferHandle::Invalid;
    }
    if (timeUbo_ != BufferHandle::Invalid) {
        device_.deleteBuffer(timeUbo_);
        timeUbo_ = BufferHandle::Invalid;
    }
    if (drawParamsFallback_ != BufferHandle::Invalid) {
        device_.deleteBuffer(drawParamsFallback_);
        drawParamsFallback_ = BufferHandle::Invalid;
    }
    skinBlocks_.shutdown();
    probeBlocks_.shutdown();
    instanceBlocks_.shutdown();
    planarBlocks_.shutdown();
    clipBlocks_.shutdown();

    materials_.clear();  // free per-material UBOs while the device is still valid
    materials_.setResourceManager(nullptr);
    lights_.free();      // free the lighting UBO while the device is still valid

    device_.shutdown();
    initialized_ = false;
    ES_LOG_INFO("RenderContext shutdown");
}

TextureHandle RenderContext::make1x1Texture(u32 rgba, u32 layers) {
    TextureDesc desc;
    desc.width = 1;
    desc.height = 1;
    desc.layers = layers;
    desc.minFilter = TextureFilter::Nearest;
    desc.magFilter = TextureFilter::Nearest;
    const std::vector<u32> texels(layers, rgba);
    return device_.createTexture(desc, GfxContent::retained(), texels.data());
}

namespace {
/// Content this context builds from nothing but code, and builds again after a loss: the device keeps no copy of it.
constexpr u32 BUILTIN_CONTENT_PROVIDER = 0x4255494C;
constexpr u32 BUILTIN_RIPPLES = 1;
}  // namespace

TextureHandle RenderContext::makeRipplesTexture() {
    TextureDesc desc;
    desc.width = RIPPLE_NORMALS_SIZE;
    desc.height = RIPPLE_NORMALS_SIZE;
    desc.wrapS = TextureWrap::Repeat;
    desc.wrapT = TextureWrap::Repeat;
    desc.mipmaps = true;
    const std::vector<u8> pixels = buildRippleNormals();
    const TextureHandle texture =
        device_.createTexture(desc, GfxContent::sourced(BUILTIN_CONTENT_PROVIDER, BUILTIN_RIPPLES), pixels.data());
    if (texture != TextureHandle::Invalid) device_.generateMipmaps(texture);
    return texture;
}

void RenderContext::restoreBuiltinContent() {
    for (const GfxOwedContent& owed : device_.owedContent()) {
        if (owed.kind != GfxOwedContent::Kind::Texture || owed.provider != BUILTIN_CONTENT_PROVIDER) continue;
        if (owed.key != BUILTIN_RIPPLES || ripplesTexture_ == TextureHandle::Invalid) {
            device_.forgoContent(owed);
            continue;
        }
        const std::vector<u8> pixels = buildRippleNormals();
        device_.updateTexture(ripplesTexture_, 0, 0, RIPPLE_NORMALS_SIZE, RIPPLE_NORMALS_SIZE, pixels.data(), false);
        device_.restoreContent(owed);
    }
}

void RenderContext::initDefaultTextures() {
    // Byte order in memory is R,G,B,A; these u32s are little-endian (so 0xAABBGGRR).
    whiteTexture_ = make1x1Texture(0xFFFFFFFF);       // RGBA(255,255,255,255)
    blackTexture_ = make1x1Texture(0xFF000000);       // RGBA(0,0,0,255)
    flatNormalTexture_ = make1x1Texture(0xFFFF8080);  // RGB(128,128,255) → normal (0,0,1)
    whiteArrayTexture_ = make1x1Texture(0xFFFFFFFF, 2);
    blackArrayTexture_ = make1x1Texture(0xFF000000, 2);
    flatNormalArrayTexture_ = make1x1Texture(0xFFFF8080, 2);
    ripplesTexture_ = makeRipplesTexture();
    ES_LOG_DEBUG("Default textures created (white {}, black {}, flatNormal {})",
                 static_cast<u32>(whiteTexture_), static_cast<u32>(blackTexture_),
                 static_cast<u32>(flatNormalTexture_));
}

void RenderContext::initFrameUbo() {
    FrameConstants initial{};
    initial.raster.w = clipDepthNearZ(device_.clipDepthRange());
    frameUbo_ = device_.createBuffer(
        {GfxBufferUsage::Uniform, static_cast<u32>(sizeof(FrameConstants)), /*dynamic=*/true},
        GfxContent::retained(), &initial);

    // The binding slot persists for the context lifetime; only the contents change
    // per frame. Every engine shader's FrameConstants block is linked to this slot
    // at compile time (Shader::compile).
    device_.setUniformBuffer(FRAME_CONSTANTS_BINDING, frameUbo_);

    TimeConstants time{};
    // The third component is the unscaled distance used by the blocker search.
    for (auto& tap : time.shadowTaps) {
        tap.z = glm::length(glm::vec2(tap));
    }
    timeUbo_ = device_.createBuffer(
        {GfxBufferUsage::Uniform, static_cast<u32>(sizeof(TimeConstants)), /*dynamic=*/true},
        GfxContent::retained(), &time);
    device_.setUniformBuffer(TIME_CONSTANTS_BINDING, timeUbo_);

    // Zeroed fallback for the shared per-draw params slot: a shader whose loose
    // uniforms were lifted into a DrawParams block but whose draw path never
    // commits (e.g. a raw material shader drawn by the batch path) must still
    // find a buffer covering its block there — members then read zero, exactly
    // what their loose-uniform ancestors read.
    const std::vector<u8> zeros(DRAW_PARAMS_FALLBACK_SIZE, 0);
    drawParamsFallback_ = device_.createBuffer(
        {GfxBufferUsage::Uniform, DRAW_PARAMS_FALLBACK_SIZE, /*dynamic=*/false},
        GfxContent::retained(), zeros.data());
    device_.setUniformBuffer(DRAW_PARAMS_BINDING, drawParamsFallback_);

    // A pose, the indirect light where a draw stands, and where its entry is. A POOL
    // each and not one buffer each, because a block rewritten between two draws of
    // one pass is read by both — see PerDrawBlocks. A draw's shapes are not one: they
    // are texels of the record texture its entry names (InstanceConstants.hpp).
    skinBlocks_.init(device_, static_cast<u32>(sizeof(SkinConstants)));
    // A run per instance, not one for the draw: the block is what a merged draw
    // says about every object in it, and GL wants the whole declared block bound.
    probeBlocks_.init(device_, PROBE_BLOCK_BYTES);
    // Where the draw's entry is, one texel of the record texture; a run's entries follow its head's, read by gl_DrawID.
    instanceBlocks_.init(device_, static_cast<u32>(sizeof(InstanceConstants)));
    planarBlocks_.init(device_, static_cast<u32>(sizeof(PlanarConstants)));
    clipBlocks_.init(device_, static_cast<u32>(sizeof(ClipConstants)));
    // What a draw with no volume reads. A pose has no zero: geometry
    // without one is drawn by a shader that does not declare the block.
    probeBlocks_.bindZero(PROBE_CONSTANTS_BINDING);
    instanceBlocks_.bindZero(INSTANCE_CONSTANTS_BINDING);
    planarBlocks_.bindZero(PLANAR_CONSTANTS_BINDING);
    clipBlocks_.bindZero(CLIP_CONSTANTS_BINDING);

    ES_LOG_DEBUG("FrameConstants UBO created (handle: {})", static_cast<u32>(frameUbo_));
}

void RenderContext::updateCameraConstants(const glm::mat4& viewProjection) {
    uploadFrameConstants(toClipDepthRange(viewProjection, device_.clipDepthRange()),
                         viewProjection);
}

void RenderContext::updateCameraConstants(const glm::mat4& viewProjection, const glm::vec2& jitterNdc, const glm::vec4& raster,
                                          const SceneDistanceFog& distanceFog, const glm::vec4& perspectiveClipPlanes) {
    const auto clip = toClipDepthRange(jitterViewProjection(viewProjection, jitterNdc), device_.clipDepthRange());
    uploadFrameConstants(clip, viewProjection, raster, distanceFog, perspectiveClipPlanes);
}

void RenderContext::updateFrameConstants(const glm::mat4& viewProjection) {
    uploadFrameConstants(viewProjection, viewProjection);
}

u32 RenderContext::frameConstantsSize() {
    return static_cast<u32>(sizeof(FrameConstants));
}

static void setFrameRenderOrigin(FrameConstants& frame) {
    const glm::dvec3 origin = renderOrigin();
    const glm::vec3 high(origin);
    const glm::vec3 low(origin - glm::dvec3(high));
    frame.renderOrigin = glm::vec4(high, low.y);
    frame.renderOriginLow = glm::vec4(low, 0.0f);
}

void RenderContext::prepareFrameConstants(BufferHandle ubo, const glm::mat4& viewProjection,
                                          std::optional<glm::vec4> sceneCamera) {
    if (ubo == BufferHandle::Invalid) return;
    FrameConstants frame{viewProjection, cameraFromViewProjection(viewProjection),
                         glm::inverse(viewProjection)};
    frame.sceneCamera = sceneCamera.value_or(frame.camera);
    setFrameRenderOrigin(frame);
    frame.raster.w = clipDepthNearZ(device_.clipDepthRange());
    device_.updateBuffer(ubo, 0, &frame, sizeof(FrameConstants));
}

void RenderContext::useFrameConstants(BufferHandle ubo, const glm::mat4& viewProjection,
                                      std::optional<glm::vec4> sceneCamera) {
    if (ubo == BufferHandle::Invalid) return;
    prepareFrameConstants(ubo, viewProjection, sceneCamera);
    bindFrameConstants(ubo);
}

void RenderContext::bindFrameConstants(BufferHandle ubo) {
    device_.setUniformBuffer(FRAME_CONSTANTS_BINDING, ubo);
    // Same re-arm the frame's own upload does: a previous pass may have left a
    // differently sized params buffer on the shared slot.
    device_.setUniformBuffer(DRAW_PARAMS_BINDING, drawParamsFallback_);
}

// `engine` is the projection in the engine's own convention, which is what the
// viewpoint is read from: the two agree on it, but only one of them is the answer
// to "where is the eye" that the rest of the engine also holds.
void RenderContext::uploadFrameConstants(const glm::mat4& upload, const glm::mat4& engine, const glm::vec4& raster,
                                         const SceneDistanceFog& distanceFog, const glm::vec4& perspectiveClipPlanes) {
    viewProjection_ = engine;
    // The viewpoint from `engine` and the un-projection from `upload`: the two
    // agree about where the eye is, but only the uploaded one describes the clip
    // space a shader will hand back.
    FrameConstants frame{upload, cameraFromViewProjection(engine), glm::inverse(upload), {},
                         raster, distanceFog, perspectiveClipPlanes};
    frame.sceneCamera = frame.camera;
    setFrameRenderOrigin(frame);
    frame.raster.w = clipDepthNearZ(device_.clipDepthRange());
    // Once a float step can consume the near distance, the translated Z row
    // cannot reliably separate it from W. Keep normal and rebased views on
    // their exact matrix path. The multiplier accounts for both clip ranges.
    auto& planes = frame.perspectiveClipPlanes;
    if (planes.x > 0.0f && planes.y > planes.x && frame.camera.w > 0.5f) {
        const auto eye = glm::abs(frame.camera);
        const f32 magnitude = std::max({eye.x, eye.y, eye.z, std::abs(upload[3].w)});
        if (magnitude * std::numeric_limits<f32>::epsilon() >= planes.x) {
            planes.w = (1.0f - frame.raster.w) * (planes.x / (planes.y - planes.x));
        }
    }
    device_.updateBuffer(frameUbo_, 0, &frame, sizeof(FrameConstants));
    // Take the binding back. A pass that draws several views points this slot at
    // one buffer per view; without this the scene would keep reading whichever
    // view was bound last, having uploaded its own camera to a buffer nothing reads.
    device_.setUniformBuffer(FRAME_CONSTANTS_BINDING, frameUbo_);
    // Re-arm the params fallback for this pass: a post-process or custom-draw
    // commit from the previous pass left its own (differently sized) buffer on
    // the shared slot.
    device_.setUniformBuffer(DRAW_PARAMS_BINDING, drawParamsFallback_);
}

void RenderContext::setFrameTime(f32 elapsedSec, u32 viewportW, u32 viewportH) {
    const f32 dt = (lastElapsed_ > 0.0f && elapsedSec > lastElapsed_) ? elapsedSec - lastElapsed_ : 0.0f;
    lastElapsed_ = elapsedSec;
    const f32 w = static_cast<f32>(viewportW);
    const f32 h = static_cast<f32>(viewportH);
    FrameTimeValues time{
        glm::vec4(elapsedSec, dt, viewExposure_, 0.0f),
        glm::vec4(w, h, w > 0.0f ? 1.0f / w : 0.0f, h > 0.0f ? 1.0f / h : 0.0f),
        qualityConstants_,
    };
    device_.updateBuffer(timeUbo_, 0, &time, sizeof(time));

    // The backbuffer follows the viewport from the same size source the frame
    // clock carries: GL tracks the canvas implicitly (no-op), WebGPU
    // reconfigures its fixed-size swapchain when the size changes. Called at
    // the top of the frame, before any pass opens.
    device_.resizeBackbuffer(viewportW, viewportH);
}

}  // namespace esengine
