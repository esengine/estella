// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

#include "ResourceManagerBindings.hpp"
#include "BoundarySpan.hpp"
#include "../resource/TextureMetadata.hpp"
#include "../text/BitmapFont.hpp"
#include "../core/Types.hpp"
#include "../core/Log.hpp"

#include <algorithm>
#include <limits>

// Outside the emscripten guard: rm_supportsCompressedFormat needs it on native too.
#include "../renderer/rhi/GfxDevice.hpp"

#ifdef __EMSCRIPTEN__
#include <emscripten/val.h>
#endif

namespace esengine {

namespace {

/**
 * The caller decides: 2 is sRGB-encoded colour, 1 is plain bytes. Promoting 1 too
 * would gamma-decode normal and roughness maps.
 */
TextureFormat boundaryTextureFormat(i32 format) {
    if (format == 0) return TextureFormat::RGB8;
    return format == 2 ? TextureFormat::SRGB8A8 : TextureFormat::RGBA8;
}

/** Bit 0 of the filter code picks linear over nearest; bit 1 asks for a mip chain, which the device rebuilds whenever
 *  the pixels change. A negative code is linear without mips. */
void applySamplingCodes(TextureSpecification& spec, i32 filterMode, i32 wrapMode) {
    const bool coded = filterMode >= 0;
    spec.generateMips = coded && (filterMode & 2) != 0;
    spec.minFilter = (coded && (filterMode & 1) == 0) ? TextureFilter::Nearest : TextureFilter::Linear;
    spec.magFilter = spec.minFilter;

    switch (wrapMode) {
        case 0: spec.wrapS = TextureWrap::Repeat; spec.wrapT = TextureWrap::Repeat; break;
        case 1: spec.wrapS = TextureWrap::ClampToEdge; spec.wrapT = TextureWrap::ClampToEdge; break;
        case 2: spec.wrapS = TextureWrap::MirroredRepeat; spec.wrapT = TextureWrap::MirroredRepeat; break;
        default: spec.wrapS = TextureWrap::ClampToEdge; spec.wrapT = TextureWrap::ClampToEdge; break;
    }
}

}  // namespace

u32 rm_createTexture(resource::ResourceManager& rm, u32 width, u32 height,
                      uintptr_t pixelsPtr, u32 pixelsLen, i32 format, bool flipY, u32 content) {
    const u8* pixels = boundarySpan<u8>(pixelsPtr, pixelsLen, "rm_createTexture");
    if (!pixels) return 0;
    ConstSpan<u8> pixelSpan(pixels, pixelsLen);

    auto handle = rm.createTexture(static_cast<resource::ResourceContent>(content), width, height,
                                   pixelSpan, boundaryTextureFormat(format), flipY);
    return handle.id();
}

u32 rm_createTextureEx(resource::ResourceManager& rm, u32 width, u32 height,
                        uintptr_t pixelsPtr, u32 pixelsLen, i32 format, bool flipY,
                        i32 filterMode, i32 wrapMode, u32 content) {
    const u8* pixels = pixelsPtr ? boundarySpan<u8>(pixelsPtr, pixelsLen, "rm_createTextureEx") : nullptr;
    if (pixelsPtr && !pixels) return 0;
    return createTextureFromPixelSpan(rm, width, height, {pixels, pixels ? pixelsLen : 0},
                                      format, flipY, filterMode, wrapMode, content);
}

u32 createTextureFromPixelSpan(resource::ResourceManager& rm, u32 width, u32 height,
                               ConstSpan<u8> pixels, i32 format, bool flipY,
                               i32 filterMode, i32 wrapMode, u32 content) {

    const TextureFormat texFormat = boundaryTextureFormat(format);

    TextureSpecification spec;
    spec.width = width;
    spec.height = height;
    spec.format = texFormat;
    applySamplingCodes(spec, filterMode, wrapMode);

    auto handle = rm.createTexture(static_cast<resource::ResourceContent>(content), spec);
    if (!handle.isValid()) {
        return 0;
    }

    auto* texture = rm.getTexture(handle);
    if (texture && !pixels.empty()) {
        const u32 channels = texFormat == TextureFormat::RGB8 ? 3 : 4;
        const u64 texels = static_cast<u64>(width) * height;
        if (texels > std::numeric_limits<u32>::max() / channels) {
            ES_LOG_ERROR("rm_createTextureEx: texture {}x{} exceeds the upload size limit", width, height);
            return handle.id();
        }
        const auto required = static_cast<u32>(texels) * channels;
        if (pixels.size() < required) {
            ES_LOG_ERROR("rm_createTextureEx: pixel buffer {} < required {}; upload skipped",
                         pixels.size(), required);
        } else {
            texture->setDataRaw(pixels.data(), required, flipY);
        }
    }

    return handle.id();
}

u32 rm_createTextureArray(resource::ResourceManager& rm, u32 width, u32 height, u32 layers,
                          uintptr_t pixelsPtr, u32 pixelsLen, i32 format,
                          i32 filterMode, i32 wrapMode, u32 content) {
    const u8* pixels = boundarySpan<u8>(pixelsPtr, pixelsLen, "rm_createTextureArray");
    if (!pixels) return 0;
    return createTextureArrayFromPixelSpan(rm, width, height, layers, {pixels, pixelsLen},
                                           format, filterMode, wrapMode, content);
}

u32 createTextureArrayFromPixelSpan(resource::ResourceManager& rm, u32 width, u32 height, u32 layers,
                                    ConstSpan<u8> pixels, i32 format, i32 filterMode, i32 wrapMode, u32 content) {
    TextureSpecification spec;
    spec.width = width;
    spec.height = height;
    spec.layers = layers;
    spec.format = format == 2 ? TextureFormat::SRGB8A8 : TextureFormat::RGBA8;
    applySamplingCodes(spec, filterMode, wrapMode);
    auto handle = rm.createTextureArray(static_cast<resource::ResourceContent>(content), spec, pixels);
    return handle.id();
}

bool rm_supportsCompressedFormat(resource::ResourceManager& rm, i32 format) {
    auto* device = rm.device();
    if (!device) return false;
    if (format < 0 || format > static_cast<i32>(GfxCompressedFormat::S3TC_DXT5_SRGB)) return false;
    return device->supportsCompressedFormat(static_cast<GfxCompressedFormat>(format));
}

u32 rm_createCompressedTexture(resource::ResourceManager& rm, u32 width, u32 height,
                               i32 format, uintptr_t dataPtr, u32 dataLen, u32 mipLevels, u32 content) {
    if (format < 0 || format > static_cast<i32>(GfxCompressedFormat::S3TC_DXT5_SRGB)) return 0;
    const u8* data = boundarySpan<u8>(dataPtr, dataLen, "rm_createCompressedTexture");
    if (!data) return 0;
    auto handle = rm.createCompressedTexture(static_cast<resource::ResourceContent>(content), width, height,
                                             static_cast<GfxCompressedFormat>(format),
                                             ConstSpan<u8>(data, dataLen),
                                             mipLevels ? mipLevels : 1);
    return handle.id();
}

u32 rm_createShader(resource::ResourceManager& rm,
                     const std::string& vertSrc, const std::string& fragSrc) {
    auto handle = rm.createShader(vertSrc, fragSrc);
    return handle.id();
}

u32 rm_registerExternalTexture(resource::ResourceManager& rm, u32 glTextureId,
                                u32 width, u32 height, u32 content) {
    auto handle = rm.registerExternalTexture(static_cast<resource::ResourceContent>(content),
                                             glTextureId, width, height);
    return handle.id();
}

u32 rm_wrapDeviceTexture(resource::ResourceManager& rm, u32 textureId, u32 width, u32 height) {
    return rm.wrapDeviceTexture(TextureHandle{textureId}, width, height).id();
}

void rm_forgoTextureContent(resource::ResourceManager& rm, u32 handle) {
    rm.forgoTextureContent(resource::TextureHandle(handle));
}

void rm_restoreTextureContent(resource::ResourceManager& rm, u32 handle) {
    rm.restoreTextureContent(resource::TextureHandle(handle));
}

u32 rm_getTextureNativeId(resource::ResourceManager& rm, u32 handle) {
    return rm.textureNativeId(resource::TextureHandle(handle));
}

bool rm_adoptTextureContent(resource::ResourceManager& rm, u32 target, u32 source) {
    return rm.adoptTextureContent(resource::TextureHandle(target), resource::TextureHandle(source));
}

std::string rm_texturesAwaitingReupload(resource::ResourceManager& rm) {
    // One crossing for all of them: a device loss owes every sourced texture at once.
    std::string out;
    for (const auto& owed : rm.texturesAwaitingReupload()) {
        if (!out.empty()) out += '\n';
        out += std::to_string(owed.handle.id());
        out += '|';
        out += std::to_string(static_cast<u32>(owed.content));
        out += '|';
        out += rm.getTexturePath(owed.handle);
    }
    return out;
}

std::string rm_meshesAwaitingRemat(resource::ResourceManager& rm) {
    std::string out;
    for (resource::MeshHandle handle : rm.meshesAwaitingRematerialization()) {
        if (!out.empty()) out += ',';
        out += std::to_string(handle.id());
    }
    return out;
}

std::string rm_meshRealizations(resource::ResourceManager& rm) {
    std::string out;
    for (const auto& row : rm.meshRealizations()) {
        if (!out.empty()) out += ',';
        out += std::to_string(row.handle);
        out += ':';
        out += row.realized ? '1' : '0';
    }
    return out;
}

u32 rm_registerExternalTextureSized(resource::ResourceManager& rm, u32 glTextureId,
                                     u32 width, u32 height, u32 bytes, u32 content) {
    auto handle = rm.registerExternalTexture(static_cast<resource::ResourceContent>(content),
                                             glTextureId, width, height, static_cast<usize>(bytes));
    return handle.id();
}

void rm_releaseTexture(resource::ResourceManager& rm, u32 handleId) {
    rm.releaseTexture(resource::TextureHandle(handleId));
}

u32 rm_getTextureRefCount(resource::ResourceManager& rm, u32 handleId) {
    return rm.getTextureRefCount(resource::TextureHandle(handleId));
}

void rm_registerTextureWithPath(resource::ResourceManager& rm, u32 handleId, const std::string& path) {
    rm.registerTextureWithPath(resource::TextureHandle(handleId), path);
}

void rm_setTextureBudget(resource::ResourceManager& rm, u32 bytes) {
    rm.setTextureBudget(static_cast<usize>(bytes));
}

void rm_setRetainedBudget(resource::ResourceManager& rm, u32 bytes) {
    rm.setRetainedBudget(static_cast<usize>(bytes));
}

u32 rm_acquireTextureByPath(resource::ResourceManager& rm, const std::string& path) {
    return rm.acquireTextureByPath(path).id();
}

bool rm_invalidateTexturePath(resource::ResourceManager& rm, const std::string& path) {
    return rm.invalidateTexturePath(path);
}

u32 rm_trimTextureCache(resource::ResourceManager& rm) {
    return static_cast<u32>(rm.trimTextureCache());
}

#ifdef __EMSCRIPTEN__
emscripten::val rm_getResourceStats(resource::ResourceManager& rm) {
    const auto st = rm.getStats();
    auto result = emscripten::val::object();
    result.set("shaderCount", static_cast<f64>(st.shaderCount));
    result.set("textureCount", static_cast<f64>(st.textureCount));
    result.set("vertexBufferCount", static_cast<f64>(st.vertexBufferCount));
    result.set("indexBufferCount", static_cast<f64>(st.indexBufferCount));
    result.set("cacheHits", static_cast<f64>(st.cacheHits));
    result.set("cacheMisses", static_cast<f64>(st.cacheMisses));
    result.set("textureBytes", static_cast<f64>(st.textureBytes));
    result.set("textureBudget", static_cast<f64>(st.textureBudget));
    result.set("textureEvictableCount", static_cast<f64>(st.textureEvictableCount));
    result.set("retainedBytes", static_cast<f64>(st.retainedBytes));
    return result;
}
#endif  // __EMSCRIPTEN__

void rm_releaseShader(resource::ResourceManager& rm, u32 handleId) {
    rm.releaseShader(resource::ShaderHandle(handleId));
}

u32 rm_getShaderRefCount(resource::ResourceManager& rm, u32 handleId) {
    return rm.getShaderRefCount(resource::ShaderHandle(handleId));
}

u32 rm_getTextureGLId(resource::ResourceManager& rm, u32 handleId) {
    auto* tex = rm.getTexture(resource::TextureHandle(handleId));
    return tex ? tex->getId() : 0;
}

f64 rm_getTextureRevision(resource::ResourceManager& rm, u32 handleId) {
    const auto* texture = rm.getTexture(resource::TextureHandle(handleId));
    const auto* device = rm.device();
    return texture && device ? static_cast<f64>(device->textureRevision(texture->handle())) : 0.0;
}

void rm_noteTextureWritten(resource::ResourceManager& rm, u32 handleId) {
    const auto* texture = rm.getTexture(resource::TextureHandle(handleId));
    if (auto* device = rm.device(); texture && device) device->noteTextureWritten(texture->handle());
}

f64 rm_getContentRevision(resource::ResourceManager& rm) {
    // Both draw from one counter that only grows (core/Revision.hpp), so the later of the two moves when either does.
    const auto* device = rm.device();
    return static_cast<f64>(std::max(rm.meshesRevision(), device ? device->texturesRevision() : u64{0}));
}

f64 rm_getClockReads(resource::ResourceManager& rm) {
    const auto* device = rm.device();
    return device ? static_cast<f64>(device->clockReads()) : 0.0;
}

i32 rm_getTextureWrap(resource::ResourceManager& rm, u32 handleId) {
    const auto* texture = rm.getTexture(resource::TextureHandle(handleId));
    const auto* device = rm.device();
    const auto* desc = texture && device ? device->textureDesc(texture->handle()) : nullptr;
    return desc ? static_cast<i32>(desc->wrapS) | (static_cast<i32>(desc->wrapT) << 2) : -1;
}

#ifdef __EMSCRIPTEN__
emscripten::val rm_getTextureDimensions(resource::ResourceManager& rm, u32 handleId) {
    auto* tex = rm.getTexture(resource::TextureHandle(handleId));
    if (!tex) {
        return emscripten::val::null();
    }
    auto result = emscripten::val::object();
    result.set("width", tex->getWidth());
    result.set("height", tex->getHeight());
    return result;
}
#endif  // __EMSCRIPTEN__

#ifdef ES_ENABLE_BITMAP_TEXT
u32 rm_loadBitmapFont(resource::ResourceManager& rm, const std::string& fntContent,
                       u32 textureHandle, u32 texWidth, u32 texHeight) {
    auto handle = rm.createBitmapFont(fntContent,
        resource::TextureHandle(textureHandle), texWidth, texHeight);
    return handle.id();
}

u32 rm_createLabelAtlasFont(resource::ResourceManager& rm, u32 textureHandle,
                              u32 texWidth, u32 texHeight, const std::string& chars,
                              u32 charWidth, u32 charHeight) {
    auto handle = rm.createLabelAtlasFont(
        resource::TextureHandle(textureHandle), texWidth, texHeight,
        chars, charWidth, charHeight);
    return handle.id();
}

void rm_releaseBitmapFont(resource::ResourceManager& rm, u32 handleId) {
    rm.releaseBitmapFont(resource::BitmapFontHandle(handleId));
}

u32 rm_getBitmapFontRefCount(resource::ResourceManager& rm, u32 handleId) {
    return rm.getBitmapFontRefCount(resource::BitmapFontHandle(handleId));
}

#ifdef __EMSCRIPTEN__
emscripten::val rm_measureBitmapText(resource::ResourceManager& rm, u32 fontHandle,
                                      const std::string& text, f32 fontSize, f32 spacing) {
    auto* font = rm.getBitmapFont(resource::BitmapFontHandle(fontHandle));
    if (!font) {
        auto result = emscripten::val::object();
        result.set("width", 0);
        result.set("height", 0);
        return result;
    }
    auto metrics = font->measureText(text, fontSize, spacing);
    auto result = emscripten::val::object();
    result.set("width", metrics.width);
    result.set("height", metrics.height);
    return result;
}
#endif  // __EMSCRIPTEN__
#endif  // ES_ENABLE_BITMAP_TEXT

bool rm_updateTextureSubregion(resource::ResourceManager& rm, u32 handleId,
                                u32 x, u32 y, u32 width, u32 height,
                                uintptr_t pixelsPtr, u32 pixelsLen) {
    const u8* pixels = boundarySpan<u8>(pixelsPtr, pixelsLen, "rm_updateTextureSubregion");
    if (!pixels) return false;
    return updateTextureSubregionFromPixelSpan(rm, handleId, x, y, width, height, {pixels, pixelsLen});
}

bool updateTextureSubregionFromPixelSpan(resource::ResourceManager& rm, u32 handleId,
                                       u32 x, u32 y, u32 width, u32 height, ConstSpan<u8> pixels) {
    auto* tex = rm.getTexture(resource::TextureHandle(handleId));
    if (!tex || pixels.empty() || pixels.size() > std::numeric_limits<u32>::max()) return false;
    return tex->updateSubRegion(x, y, width, height, pixels.data(), static_cast<u32>(pixels.size()), /*flipY=*/false);
}

void rm_setTextureMetadata(resource::ResourceManager& rm, u32 handleId,
                            f32 left, f32 right, f32 top, f32 bottom) {
    // The border alone: an outline already set on the texture stays.
    const auto* current = rm.getTextureMetadata(resource::TextureHandle(handleId));
    resource::TextureMetadata metadata = current ? *current : resource::TextureMetadata{};
    metadata.sliceBorder.left = left;
    metadata.sliceBorder.right = right;
    metadata.sliceBorder.top = top;
    metadata.sliceBorder.bottom = bottom;
    rm.setTextureMetadata(resource::TextureHandle(handleId), metadata);
}

void rm_setTextureOutlinePoint(resource::ResourceManager& rm, u32 handleId, u32 index, u32 count, f32 u, f32 v) {
    // More corners than the build ever writes (eight, and up to four more where the picture's edge cuts them).
    constexpr u32 kMaxCorners = 16;
    if (count > kMaxCorners || (count > 0 && index >= count)) return;
    const auto* current = rm.getTextureMetadata(resource::TextureHandle(handleId));
    resource::TextureMetadata metadata = current ? *current : resource::TextureMetadata{};
    metadata.outline.resize(count);
    if (count > 0) metadata.outline[index] = {std::clamp(u, 0.0f, 1.0f), std::clamp(v, 0.0f, 1.0f)};
    rm.setTextureMetadata(resource::TextureHandle(handleId), metadata);
}

}  // namespace esengine

