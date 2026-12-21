// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once


#include "../core/Types.hpp"
#include "../resource/ResourceManager.hpp"
#include <string>

// Web-only: a native build compiles this TU without the entry points that return a val.
#ifdef __EMSCRIPTEN__
namespace emscripten {
    class val;
}
#endif

namespace esengine {

/** A texture's `content` is a resource::ResourceContent: who refills it after a device loss. */
u32 rm_createTexture(resource::ResourceManager& rm, u32 width, u32 height,
                      uintptr_t pixelsPtr, u32 pixelsLen, i32 format, bool flipY, u32 content);
u32 rm_createTextureEx(resource::ResourceManager& rm, u32 width, u32 height,
                        uintptr_t pixelsPtr, u32 pixelsLen, i32 format, bool flipY,
                        i32 filterMode, i32 wrapMode, u32 content);
/// Upload from bytes whose lifetime was checked by the caller. An empty span creates storage only.
u32 createTextureFromPixelSpan(resource::ResourceManager& rm, u32 width, u32 height,
                               ConstSpan<u8> pixels, i32 format, bool flipY,
                               i32 filterMode, i32 wrapMode, u32 content);
/**
 * A 2D texture array of `layers` RGBA8 layers, `pixelsLen` bytes of them back to back. `filterMode` and `wrapMode`
 * are createTextureEx's codes; there is no flipY, the layers are taken in the rows given.
 */
u32 rm_createTextureArray(resource::ResourceManager& rm, u32 width, u32 height, u32 layers,
                          uintptr_t pixelsPtr, u32 pixelsLen, i32 format,
                          i32 filterMode, i32 wrapMode, u32 content);
/// Upload packed layers from bytes whose lifetime was checked by the caller.
u32 createTextureArrayFromPixelSpan(resource::ResourceManager& rm, u32 width, u32 height, u32 layers,
                                    ConstSpan<u8> pixels, i32 format, i32 filterMode, i32 wrapMode, u32 content);
u32 rm_createShader(resource::ResourceManager& rm,
                     const std::string& vertSrc, const std::string& fragSrc);
/** Whether the active backend samples this compressed format; WebGL extensions answer for one backend only. */
bool rm_supportsCompressedFormat(resource::ResourceManager& rm, i32 format);

/** Uploads pre-transcoded blocks (level 0 first) as one compressed texture. */
u32 rm_createCompressedTexture(resource::ResourceManager& rm, u32 width, u32 height,
                               i32 format, uintptr_t dataPtr, u32 dataLen, u32 mipLevels, u32 content);

u32 rm_registerExternalTexture(resource::ResourceManager& rm, u32 glTextureId,
                                u32 width, u32 height, u32 content);

/** @brief A resource handle for a device texture another owner keeps (a render target's colour). */
u32 rm_wrapDeviceTexture(resource::ResourceManager& rm, u32 textureId, u32 width, u32 height);

/** @brief Gives up on an owed texture's content; it keeps blank storage. */
void rm_forgoTextureContent(resource::ResourceManager& rm, u32 handle);
void rm_restoreTextureContent(resource::ResourceManager& rm, u32 handle);
u32 rm_getTextureNativeId(resource::ResourceManager& rm, u32 handle);

/** @brief The textures the device is waiting for content for, as `handle|content|path` lines. */
std::string rm_texturesAwaitingReupload(resource::ResourceManager& rm);

/** @brief Moves a freshly loaded texture's pixels behind an owed handle. */
bool rm_adoptTextureContent(resource::ResourceManager& rm, u32 target, u32 source);

/** @brief Replayable meshes still owed their geometry, as comma-separated handle ids.
 *         No path: the asset layer holds it. */
std::string rm_meshesAwaitingRemat(resource::ResourceManager& rm);

/** @brief Every live mesh as `handle:realized`. */
std::string rm_meshRealizations(resource::ResourceManager& rm);

u32 rm_registerExternalTextureSized(resource::ResourceManager& rm, u32 glTextureId,
                                     u32 width, u32 height, u32 bytes, u32 content);
void rm_releaseTexture(resource::ResourceManager& rm, u32 handleId);
u32 rm_getTextureRefCount(resource::ResourceManager& rm, u32 handleId);
void rm_registerTextureWithPath(resource::ResourceManager& rm, u32 handleId, const std::string& path);
void rm_setTextureBudget(resource::ResourceManager& rm, u32 bytes);
void rm_setRetainedBudget(resource::ResourceManager& rm, u32 bytes);
u32 rm_acquireTextureByPath(resource::ResourceManager& rm, const std::string& path);
bool rm_invalidateTexturePath(resource::ResourceManager& rm, const std::string& path);
u32 rm_trimTextureCache(resource::ResourceManager& rm);
#ifdef __EMSCRIPTEN__
emscripten::val rm_getResourceStats(resource::ResourceManager& rm);
#endif
void rm_releaseShader(resource::ResourceManager& rm, u32 handleId);
u32 rm_getShaderRefCount(resource::ResourceManager& rm, u32 handleId);
u32 rm_getTextureGLId(resource::ResourceManager& rm, u32 handleId);
f64 rm_getTextureRevision(resource::ResourceManager& rm, u32 handleId);
/// The host wrote the texture's pixels itself, past the engine: its revision moves as for an update.
void rm_noteTextureWritten(resource::ResourceManager& rm, u32 handleId);
/// Moves whenever any texture or mesh is made, written or released.
f64 rm_getContentRevision(resource::ResourceManager& rm);
/// Moves while what is drawn reads the frame clock: a picture that moves with nothing written.
f64 rm_getClockReads(resource::ResourceManager& rm);
/// S and T wrap ordinals packed in two bits each, or -1 for an unknown texture.
i32 rm_getTextureWrap(resource::ResourceManager& rm, u32 handleId);
#ifdef __EMSCRIPTEN__
emscripten::val rm_getTextureDimensions(resource::ResourceManager& rm, u32 handleId);
#endif
#ifdef ES_ENABLE_BITMAP_TEXT
u32 rm_loadBitmapFont(resource::ResourceManager& rm, const std::string& fntContent,
                       u32 textureHandle, u32 texWidth, u32 texHeight);
u32 rm_createLabelAtlasFont(resource::ResourceManager& rm, u32 textureHandle,
                              u32 texWidth, u32 texHeight, const std::string& chars,
                              u32 charWidth, u32 charHeight);
void rm_releaseBitmapFont(resource::ResourceManager& rm, u32 handleId);
u32 rm_getBitmapFontRefCount(resource::ResourceManager& rm, u32 handleId);
#ifdef __EMSCRIPTEN__
emscripten::val rm_measureBitmapText(resource::ResourceManager& rm, u32 fontHandle,
                                      const std::string& text, f32 fontSize, f32 spacing);
#endif
#endif
bool rm_updateTextureSubregion(resource::ResourceManager& rm, u32 handleId,
                                u32 x, u32 y, u32 width, u32 height,
                                uintptr_t pixelsPtr, u32 pixelsLen);
bool updateTextureSubregionFromPixelSpan(resource::ResourceManager& rm, u32 handleId,
                                       u32 x, u32 y, u32 width, u32 height, ConstSpan<u8> pixels);

void rm_setTextureMetadata(resource::ResourceManager& rm, u32 handleId,
                            f32 left, f32 right, f32 top, f32 bottom);
/** Sets corner @p index of @p count in TextureMetadata::outline, (u, v) in 0..1. A count of 0 drops the outline. */
void rm_setTextureOutlinePoint(resource::ResourceManager& rm, u32 handleId, u32 index, u32 count, f32 u, f32 v);

}  // namespace esengine

