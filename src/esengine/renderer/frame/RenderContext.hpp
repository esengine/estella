// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderContext.hpp
 * @brief   Injectable renderer state: shared shaders and geometry.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

// Project includes
#include "../../core/Types.hpp"
#include "../rhi/Buffer.hpp"
#include "../rhi/GfxEnums.hpp"
#include "../store/LightStore.hpp"
#include "../store/ProbeStore.hpp"
#include "../store/ReflectionStore.hpp"
#include "../rhi/PerDrawBlocks.hpp"
#include "../store/MaterialStore.hpp"
#include "../rhi/Shader.hpp"
#include "./FrameConstants.hpp"
#include "./QualityValues.hpp"
#include "./DynamicGIState.hpp"

// Third-party
#include <glm/glm.hpp>
#include <optional>

namespace esengine {

// =============================================================================
// RenderContext Class
// =============================================================================

/** @brief Shared renderer resources and view-projection state. */
class GfxDevice;

class RenderContext {
public:
    explicit RenderContext(GfxDevice& device);
    RenderContext() = delete;
    ~RenderContext();

    DynamicGIState& dynamicGI() { return dynamicGI_; }

    // Non-copyable
    RenderContext(const RenderContext&) = delete;
    RenderContext& operator=(const RenderContext&) = delete;

    // =========================================================================
    // Lifecycle
    // =========================================================================

    /**
     * @brief Initializes rendering resources
     * @details Creates the quad VAO, shaders, and default textures.
     */
    void init();

    /**
     * @brief Releases all rendering resources
     */
    void shutdown();

    /**
     * @brief Builds again what this context made from code alone and the device lost: call once the device is back.
     */
    void restoreBuiltinContent();

    /**
     * @brief Checks if the context is initialized
     * @return True if init() has been called successfully
     */
    bool isInitialized() const { return initialized_; }

    // =========================================================================
    // Program readiness
    // =========================================================================

    /** @brief Program readiness generation; records stamped older are re-derived. Not the device generation. */
    u64 programEpoch() const { return program_epoch_; }

    /** @brief Any operation that can make ready programs cold must call this. */
    void advanceProgramEpoch() { ++program_epoch_; }

    // =========================================================================
    // State Access
    // =========================================================================

    /**
     * @brief Gets the current view-projection matrix
     * @return Reference to the matrix
     */
    glm::mat4& viewProjection() { return viewProjection_; }

    /**
     * @brief Gets the current view-projection matrix (const)
     * @return Const reference to the matrix
     */
    const glm::mat4& viewProjection() const { return viewProjection_; }

    // =========================================================================
    // Internal Resources
    // =========================================================================

    /**
     * @brief Gets the white texture handle's raw value (for untextured quads)
     */
    u32 getWhiteTextureId() const { return static_cast<u32>(whiteTexture_); }

    /// The white 1x1 as a typed handle — what a lost texture is parked on until
    /// its content is re-uploaded.
    TextureHandle getWhiteTexture() const { return whiteTexture_; }

    /// The black 1x1's raw value: what a unit no draw reads is bound to.
    u32 getBlackTextureId() const { return static_cast<u32>(blackTexture_); }


    /**
     * @brief Point the frame at what a CAMERA sees.
     * @details Keeps the projection in the engine's convention and uploads it in
     *          the device's. This is the one place that conversion happens.
     */
    void updateCameraConstants(const glm::mat4& viewProjection);
    /** @brief Camera constants with a sub-pixel jitter for TAA; culling keeps the unjittered matrix. */
    void updateCameraConstants(const glm::mat4& viewProjection, const glm::vec2& jitterNdc, const glm::vec4& raster = glm::vec4(0.0f),
                               const SceneDistanceFog& distanceFog = {}, const glm::vec4& perspectiveClipPlanes = glm::vec4(0.0f));

    /** @brief The height fog the scene's shaders draw, for the next camera constants uploaded; one whose distance fog is off reads none of it. */
    void setSceneHeightFog(const SceneHeightFog& fog) { scene_height_fog_ = fog; }

    /** @brief Frame constants for a pass whose projection already suits the device (shadow cascades), unconverted. */
    void updateFrameConstants(const glm::mat4& viewProjection);

    /**
     * @brief Bind frame constants from a caller-owned buffer, one per view, since buffer writes do not interleave
     * with recorded draws.
     */
    void useFrameConstants(BufferHandle ubo, const glm::mat4& viewProjection,
                           std::optional<glm::vec4> sceneCamera = std::nullopt);
    /// Stage a light view before the render passes and switch to it without a mid-pass upload.
    void prepareFrameConstants(BufferHandle ubo, const glm::mat4& viewProjection,
                               std::optional<glm::vec4> sceneCamera = std::nullopt);
    void bindFrameConstants(BufferHandle ubo);

    /** @brief The buffer the camera's FrameConstants live in, for a compute pass that reads them (it is bound at group 0). */
    BufferHandle frameUbo() const { return frameUbo_; }

    /** @brief Bytes a buffer passed to useFrameConstants must hold. */
    static u32 frameConstantsSize();

    /** @brief Uploads the frame clock + canvas size into the injected TimeConstants UBO. */
    void setFrameTime(f32 elapsedSec, u32 viewportW, u32 viewportH);

    /**
     * @brief The editor view's exposure, in stops, carried to the output blit in
     *        u_time.z. VIEW state: zero (the default, and every packaged build) is
     *        exp2(0) = 1, an exact no-op.
     */
    void setViewExposure(f32 ev) { viewExposure_ = ev; }
    void setQualityConstants(const glm::vec4& values) { qualityConstants_ = values; }
    const glm::vec4& qualityConstants() const { return qualityConstants_; }
    f32 viewExposure() const { return viewExposure_; }

    QualityValues& qualityValues() { return qualityValues_; }
    const QualityValues& qualityValues() const { return qualityValues_; }

    /**
     * @brief The engine-side material registry (handle -> resolved render state).
     * @details Written by the SDK material binding (defineMaterial) and read by the render
     *          collect path to resolve a component's material handle into shader + pipeline
     *          state. Lives here so both sides reach it without a global lookup.
     */
    MaterialStore& materials() { return materials_; }
    const MaterialStore& materials() const { return materials_; }

    /**
     * @brief The engine-side per-frame 2D light registry (binding 2 LightConstants UBO).
     * @details Filled by the render collect path from the scene's Light components and uploaded
     *          once per frame; Lit material shaders read it. Lives here next to materials() so
     *          the render path reaches one store / one UBO without a global lookup.
     */
    LightStore& lights() { return lights_; }
    const LightStore& lights() const { return lights_; }

    /** @brief The frame's probe volumes. Gathered beside the lights, because it
     *         answers the same question at the points a light cannot be asked. */
    ProbeStore& probes() { return probes_; }
    const ProbeStore& probes() const { return probes_; }

    /** @brief The frame's reflection probes — the same question about the half of
     *         the environment a surface MIRRORS rather than scatters. */
    ReflectionStore& reflections() { return reflections_; }
    const ReflectionStore& reflections() const { return reflections_; }

private:
    DynamicGIState dynamicGI_;
    void initDefaultTextures();
    TextureHandle make1x1Texture(u32 rgba, u32 layers = 1);
    TextureHandle makeRipplesTexture();
    void initFrameUbo();

    void uploadFrameConstants(const glm::mat4& upload, const glm::mat4& engine, const glm::vec4& raster = glm::vec4(0.0f),
                              const SceneDistanceFog& distanceFog = {}, const glm::vec4& perspectiveClipPlanes = glm::vec4(0.0f));

    SceneHeightFog scene_height_fog_;
    glm::mat4 viewProjection_{1.0f};
    u64 program_epoch_ = 0;

    TextureHandle whiteTexture_ = TextureHandle::Invalid;
    /// Layers (two: one layer is a plain 2D texture) of white, black and a flat normal: what an unset `textureArray` param binds.
    TextureHandle whiteArrayTexture_ = TextureHandle::Invalid;
    TextureHandle blackArrayTexture_ = TextureHandle::Invalid;
    TextureHandle flatNormalArrayTexture_ = TextureHandle::Invalid;
    TextureHandle blackTexture_ = TextureHandle::Invalid;
    TextureHandle flatNormalTexture_ = TextureHandle::Invalid;
    TextureHandle ripplesTexture_ = TextureHandle::Invalid;
    BufferHandle frameUbo_ = BufferHandle::Invalid;
    BufferHandle timeUbo_ = BufferHandle::Invalid;
    BufferHandle drawParamsFallback_ = BufferHandle::Invalid;
    /// A block each per skinned draw, per draw standing in a volume, and per
    /// draw reading the record texture. One buffer EACH and not one shared: see
    /// PerDrawBlocks.
    PerDrawBlocks skinBlocks_;
    PerDrawBlocks probeBlocks_;
    PerDrawBlocks instanceBlocks_;
    PerDrawBlocks planarBlocks_;
    PerDrawBlocks clipBlocks_;

public:
    /** @brief The blocks the draw loop rewrites before each draw. */
    PerDrawBlockSet perDrawBlocks() {
        return {&skinBlocks_, &probeBlocks_, &instanceBlocks_, &planarBlocks_, &clipBlocks_};
    }
    /** @brief Hand every one of them back at the top of a frame. */
    void beginPerDrawBlocks() {
        skinBlocks_.beginFrame();
        probeBlocks_.beginFrame();
        instanceBlocks_.beginFrame();
        planarBlocks_.beginFrame();
        clipBlocks_.beginFrame();
    }

private:
    f32 lastElapsed_ = 0.0f;
    f32 viewExposure_ = 0.0f;
    glm::vec4 qualityConstants_{0.0f};
    QualityValues qualityValues_;
    MaterialStore materials_;
    LightStore lights_;
    ProbeStore probes_;
    ReflectionStore reflections_;

    GfxDevice& device_;
    bool initialized_ = false;
};

}  // namespace esengine
