// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once


#include "../core/Types.hpp"
#include <string>

namespace esengine {

bool postprocess_init(u32 width, u32 height);
void postprocess_shutdown();
void postprocess_resize(u32 width, u32 height);
u32 postprocess_addPass(const std::string& name, u32 shaderHandle);
/**
 * @brief Adds a pass that is a WGSL compute shader over the picture (see PostProcessPipeline::addComputePass).
 * @param params The names of the f32 params the shader's block holds, in order, comma separated.
 * @details On a device with no compute stage the pass is left out of the chain and the picture goes through as it was.
 */
u32 postprocess_addComputePass(const std::string& name, const std::string& wgsl, const std::string& params,
                               u32 workgroupX, u32 workgroupY);
/** @brief Whether compute passes run on this device: WebGPU yes, WebGL2 no. */
bool postprocess_supportsCompute();
/**
 * @brief Adds a pass the engine implements itself ("voxelGI"); its parameters are set by name like any pass's.
 * @details On a device with no compute stage the pass is left out of the chain and the picture goes through as it was.
 */
u32 postprocess_addNativePass(const std::string& name, const std::string& kind);
/**
 * @brief Hands the dynamic GI the scene it traces, laid out as sdk/src/gi/gpuScene.ts writes it.
 * @details The engine copies the data. All pointers and counts zero withdraw the scene.
 * @return false when no renderer is active or a span or header is invalid.
 */
bool postprocess_setGIScene(uintptr_t headerPtr, u32 headerCount, uintptr_t sdfPtr, u32 sdfCount, uintptr_t instancesPtr, u32 instanceCount,
                            uintptr_t pixelsPtr, u32 pixelCount);
/**
 * @brief Updates the GI header and @p sdfCount field floats from @p sdfOffset; the cards keep their light.
 * @return false when there is no scene yet, or the range falls outside it.
 */
bool postprocess_updateGIField(uintptr_t headerPtr, u32 headerCount, uintptr_t sdfPtr, u32 sdfOffset, u32 sdfCount);
/** The project's multisampling request for the scene target; 1 = off. Clamped to the device. */
void postprocess_setMsaaSamples(u32 samples);
/// What the scene target is actually multisampled at; 0 when nothing can answer.
u32 postprocess_effectiveMsaaSamples();
u32 postprocess_maxMsaaSamples();

/**
 * @brief The format the last frame committed to, as four floats at @p outPtr:
 *        requested, effective, refusal, linear. Returns 0 before any frame has.
 * @details `linear` false means the project never asked for HDR, not a fallback.
 */
i32 postprocess_hdrFormat(uintptr_t outPtr);

/** @brief The last committed decision as words: "requested|effective|reason"; empty before one. */
std::string postprocess_hdrFormatNames();
/** Draw a pass at a fraction of the chain size; the next pass upsamples it. */
void postprocess_setPassScale(const std::string& passName, f32 scale);
/** A later pass of a multi-pass effect: it composites over that effect's input. */
void postprocess_setPassContinuesEffect(const std::string& passName);
/** The programs @p passName is drawn with where it is the last of the chain (PostProcessPipeline::setPassDisplay). */
void postprocess_setPassDisplay(const std::string& passName, u32 shaderHandle, u32 tableShaderHandle);
/** Draw @p passName once more next frame into a width x height RGBA8 panorama, its `u_skyCapture` param at 1. */
void postprocess_requestSkyCapture(const std::string& passName, u32 width, u32 height);
/** 0 = not yet, 1 = ready to take, 2 = nothing asked for or it failed. Call between frames. */
i32 postprocess_pollSkyCapture();
/** Copies the ready capture (RGBA8, rows bottom-up) to @p dst; false when it does not fit @p bytes or is not ready. */
bool postprocess_takeSkyCapture(uintptr_t dst, u32 bytes);
/** The dynamic GI's last-frame work counters (DynamicGIStats), written as floats to @p dst; returns how many, 0 when @p capacity is short. */
u32 postprocess_giStats(uintptr_t dst, u32 capacity);
void postprocess_setUniformFloat(const std::string& passName,
                                  const std::string& uniform, f32 value);
/** Sets a pass's float uniforms in order. Names are newline-separated and values are copied from the caller's heap. */
bool postprocess_setUniformFloats(const std::string& passName, const std::string& names, uintptr_t valuesPtr, u32 count);
void postprocess_setPassTexture(const std::string& passName,
                                const std::string& uniform, u32 textureHandle);
void postprocess_setUniformVec4(const std::string& passName,
                                 const std::string& uniform,
                                 f32 x, f32 y, f32 z, f32 w);
void postprocess_begin();
void postprocess_end();
bool postprocess_isInitialized();
void postprocess_setBypass(bool bypass);
/** The curve the chain applies on the way out: 0 = none, 1 = ACES filmic. */
void postprocess_setOutputTransform(u32 transform);
/** A 1024x32 display LUT (texture handle, 0 for none) the last pass applies, by @p amount 0 to 1; released with the passes. */
void postprocess_setDisplayLut(u32 textureHandle, f32 amount);
/** The editor view's exposure in stops (EV); 0 is exact identity. View state, never saved. */
void postprocess_setViewExposure(f32 ev);
void postprocess_clearPasses();
void postprocess_setOutputViewport(u32 x, u32 y, u32 w, u32 h);
/** See PostProcessPipeline::setPresentRequired. */
void postprocess_setPresentRequired(bool required);
/** See PostProcessPipeline::setPresentPixelArt. */
void postprocess_setPresentPixelArt(bool pixelArt);

void postprocess_beginScreenCapture();
void postprocess_endScreenCapture();
void postprocess_executeScreenPasses();
u32 postprocess_addScreenPass(const std::string& name, u32 shaderHandle);
void postprocess_clearScreenPasses();
void postprocess_setScreenUniformFloat(const std::string& passName,
                                        const std::string& uniform, f32 value);
void postprocess_setScreenUniformVec4(const std::string& passName,
                                       const std::string& uniform,
                                       f32 x, f32 y, f32 z, f32 w);

}  // namespace esengine

