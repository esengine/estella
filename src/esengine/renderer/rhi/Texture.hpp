// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Texture.hpp
 * @brief   2D textures.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

// Project includes
#include "../../core/Types.hpp"
#include "./GfxContent.hpp"
#include "./GfxEnums.hpp"

// Standard library
#include <span>
#include <string>
#include <vector>

namespace esengine {

class GfxDevice;

// =============================================================================
// Texture Enums
// =============================================================================

// TextureFilter / TextureWrap live in GfxEnums.hpp with the other backend-agnostic
// sampling enums; TextureFormat below is this wrapper's user-facing format set.

/**
 * @brief Texture pixel format
 */
enum class TextureFormat {
    None = 0,
    RGB8,     ///< 3 channels, 8 bits each (24 bpp)
    RGBA8,    ///< 4 channels, 8 bits each (32 bpp)
    SRGB8A8,  ///< sRGB-encoded RGBA8: hardware-linearized on sample (32 bpp)
    RGBA16F,  ///< Half-float HDR (64 bpp); render use gated on supportsFloatTargets
    RGBA32F,  ///< Full-float storage (128 bpp); fetched by texel, never filtered
    Depth24   ///< Depth buffer format (24 bits)
};

// =============================================================================
// Texture Specification
// =============================================================================

/** @brief Size, format, filtering and wrapping. */
struct TextureSpecification {
    /** @brief Texture width in pixels */
    u32 width = 1;
    /** @brief Texture height in pixels */
    u32 height = 1;
    /** @brief Pixel format */
    TextureFormat format = TextureFormat::RGBA8;
    /** @brief Minification filter */
    TextureFilter minFilter = TextureFilter::Linear;
    /** @brief Magnification filter */
    TextureFilter magFilter = TextureFilter::Linear;
    /** @brief Horizontal wrap mode */
    TextureWrap wrapS = TextureWrap::Repeat;
    /** @brief Vertical wrap mode */
    TextureWrap wrapT = TextureWrap::Repeat;
    /** @brief Generate mipmaps automatically */
    bool generateMips = true;
    /** @brief Number of layers in a texture array or volume (see TextureDesc::layers) */
    u32 layers = 1;
    /** @brief A 3D texture `layers` deep (see TextureDesc::volume) */
    bool volume = false;
    /** @brief Request an array view when there is just one layer (see TextureDesc::array) */
    bool array = false;
};

// =============================================================================
// Texture Class
// =============================================================================

/** @brief A 2D texture. */
class Texture {
public:
    Texture() = default;
    virtual ~Texture();

    // Non-copyable, movable
    Texture(const Texture&) = delete;
    Texture& operator=(const Texture&) = delete;
    Texture(Texture&& other) noexcept;
    Texture& operator=(Texture&& other) noexcept;

    // =========================================================================
    // Creation
    // =========================================================================

    /** @brief An empty texture, filled with setData(). */
    static Unique<Texture> create(GfxDevice& device, GfxContent content, const TextureSpecification& spec);

    /** @brief A texture from width x height x channels bytes. */
    static Unique<Texture> create(GfxDevice& device, GfxContent content, u32 width, u32 height,
                                   std::span<const u8> pixels,
                                   TextureFormat format = TextureFormat::RGBA8,
                                   bool flipY = false);

    /** @brief A texture from a pixel vector, optionally flipped. */
    static Unique<Texture> create(GfxDevice& device, GfxContent content, u32 width, u32 height,
                                   const std::vector<u8>& pixels,
                                   TextureFormat format = TextureFormat::RGBA8,
                                   bool flipY = false);

    /**
     * @brief Names a texture the device already holds for another owner (a render
     *        target's colour plane), without taking it over.
     */
    static Unique<Texture> borrow(GfxDevice& device, TextureHandle texture, u32 width, u32 height);

    /**
     * @brief Creates a 2D texture array from `spec.layers` layers of `spec.width` x `spec.height`.
     * @param pixels The layers back to back, layer 0 first, rows bottom-up as the engine samples them;
     *        `spec.width * spec.height * bpp * spec.layers` bytes. Its contents are fixed: setData is refused.
     */
    static Unique<Texture> createArray(GfxDevice& device, GfxContent content, const TextureSpecification& spec,
                                       const void* pixels);

    /**
     * @brief Takes @p from's pixels behind this texture's handle; @p from is empty afterwards.
     * @details How owed content is paid: the provider loads it the ordinary way and
     *          hands the result over, so nothing that names this texture changes.
     */
    bool adoptContent(Texture& from);

    // =========================================================================
    // Operations
    // =========================================================================

    /**
     * @brief Binds the texture to a texture unit
     * @param slot Texture unit index (0-7 typical for WebGL)
     */
    void bind(u32 slot = 0) const;

    /** @brief Unbinds the texture */
    void unbind() const;

    /**
     * @brief Updates texture pixel data from span
     * @param pixels New pixel data
     */
    void setData(std::span<const u8> pixels);

    /**
     * @brief Updates texture pixel data from vector
     * @param pixels New pixel data
     */
    void setData(const std::vector<u8>& pixels);

    /** @brief Upload a tightly packed sub-rectangle (glyph atlas packing), fully inside the texture. */
    bool updateSubRegion(u32 xoffset, u32 yoffset, u32 width, u32 height,
                         const void* data, u32 sizeBytes, bool flipY = false);

    // =========================================================================
    // Properties
    // =========================================================================

    /** @brief Gets the device texture handle */
    TextureHandle handle() const { return handle_; }

    /** @brief Gets the texture handle's raw value, for command payloads and the WASM boundary */
    u32 getId() const { return static_cast<u32>(handle_); }

    /** @brief Gets the texture width in pixels */
    u32 getWidth() const { return width_; }

    /** @brief Gets the texture height in pixels */
    u32 getHeight() const { return height_; }

    /** @brief Gets the pixel format */
    TextureFormat getFormat() const { return format_; }

    /**
     * @brief Compares textures by GPU ID
     * @param other Texture to compare with
     * @return True if same GPU texture
     */
    bool operator==(const Texture& other) const {
        return handle_ == other.handle_;
    }

    // =========================================================================
    // Raw API for internal use only
    // =========================================================================

    /** @brief A texture from a raw pixel pointer. */
    static Unique<Texture> createRaw(GfxDevice& device, GfxContent content, u32 width, u32 height,
                                      const void* data,
                                      TextureFormat format = TextureFormat::RGBA8,
                                      bool flipY = false);

    /**
     * @brief A 3D texture, linearly filtered across all three axes and clamped at every edge.
     * @param data Its slices back to back, slice 0 first: width * height * depth texels.
     */
    static Unique<Texture> createVolume(GfxDevice& device, GfxContent content, u32 width, u32 height, u32 depth,
                                        const void* data, TextureFormat format);

    /**
     * @brief Creates a block-compressed texture (KTX2 → ETC2/ASTC/BC), uploading
     *        the pre-compressed blocks in one shot. No setDataRaw afterward —
     *        compressed data is immutable here.
     * @param data Compressed block data for mip level 0.
     */
    static Unique<Texture> createCompressed(GfxDevice& device, GfxContent content, u32 width, u32 height,
                                            GfxCompressedFormat format, std::span<const u8> data,
                                            u32 mipLevels = 1);

    /**
     * @brief Hands the device a texture the host made with its own API; the device owns it from here.
     * @param glTextureId The host's id for it (a WebGL texture registered with the GL layer)
     */
    static Unique<Texture> createFromExternalId(GfxDevice& device, GfxContent content, u32 glTextureId,
                                                 u32 width, u32 height,
                                                 TextureFormat format = TextureFormat::RGBA8);

    /**
     * @brief Updates texture pixel data from raw pointer (internal use)
     * @param data Pointer to pixel data
     * @param sizeBytes Size of data in bytes
     */
    void setDataRaw(const void* data, u32 sizeBytes, bool flipY = false);

private:
    /** @brief Create the GPU texture. @return True on success. */
    bool initialize(const TextureSpecification& spec, GfxContent content, const void* pixels, bool flipY);

    GfxDevice* device_ = nullptr;  ///< Set by the create* factories; all GL goes through it.
    TextureHandle handle_ = TextureHandle::Invalid;
    u32 width_ = 0;
    u32 height_ = 0;
    TextureFormat format_ = TextureFormat::None;
    /// False for a borrowed texture, whose owner deletes it.
    bool owns_ = true;
};

}  // namespace esengine
