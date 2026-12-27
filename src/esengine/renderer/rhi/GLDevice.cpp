// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    GLDevice.cpp
 * @brief   OpenGL ES / WebGL implementation of GfxDevice.
 */

#include "./GLDevice.hpp"
#include "./ByteMipFilter.hpp"
#include "./OpenGLHeaders.hpp"
#include "./GlslLoopFloor.hpp"
#include "../../core/Log.hpp"
#include "../../core/ThreadCpuTime.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../store/InstanceConstants.hpp"

#ifdef __EMSCRIPTEN__
#include <emscripten/html5.h>
#include <webgl/webgl1_ext.h>
#include <webgl/webgl2.h>  // glGetBufferSubData: a readback's bytes out of its pixel-pack buffer
#endif

#include <bit>
#include <chrono>
#include <cstdlib>
#include <cstring>

#ifndef GL_DEPTH_STENCIL
    #define GL_DEPTH_STENCIL 0x84F9
#endif
#ifndef GL_NUM_EXTENSIONS
    #define GL_NUM_EXTENSIONS 0x821D
#endif
// Compressed-texture internal formats. ETC2/EAC is core in GLES3/WebGL2; ASTC and
// S3TC are extension tokens that may be absent from the core gl3.h, so fall back to
// the literal enum values.
#ifndef GL_COMPRESSED_RGB8_ETC2
    #define GL_COMPRESSED_RGB8_ETC2 0x9274
#endif
#ifndef GL_COMPRESSED_RGBA8_ETC2_EAC
    #define GL_COMPRESSED_RGBA8_ETC2_EAC 0x9278
#endif
#ifndef GL_COMPRESSED_RGBA_ASTC_4x4_KHR
    #define GL_COMPRESSED_RGBA_ASTC_4x4_KHR 0x93B0
#endif
#ifndef GL_COMPRESSED_RGBA_ASTC_8x8_KHR
    #define GL_COMPRESSED_RGBA_ASTC_8x8_KHR 0x93B7
#endif
#ifndef GL_COMPRESSED_RGBA_S3TC_DXT1_EXT
    #define GL_COMPRESSED_RGBA_S3TC_DXT1_EXT 0x83F1
#endif
#ifndef GL_COMPRESSED_RGBA_S3TC_DXT5_EXT
    #define GL_COMPRESSED_RGBA_S3TC_DXT5_EXT 0x83F3
#endif
#ifndef GL_COMPRESSED_SRGB8_ALPHA8_ETC2_EAC
    #define GL_COMPRESSED_SRGB8_ALPHA8_ETC2_EAC 0x9279
#endif
#ifndef GL_COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR
    #define GL_COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR 0x93D0
#endif
#ifndef GL_COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT
    #define GL_COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT 0x8C4F
#endif
#ifndef GL_SRGB8_ALPHA8
    #define GL_SRGB8_ALPHA8 0x8C43
#endif
#ifndef GL_RGBA16F
    #define GL_RGBA16F 0x881A
#endif
#ifndef GL_RGBA32F
    #define GL_RGBA32F 0x8814
#endif
#ifndef GL_RG16F
    #define GL_RG16F 0x822F
#endif
#ifndef GL_RG
    #define GL_RG 0x8227
#endif
#ifndef GL_HALF_FLOAT
    #define GL_HALF_FLOAT 0x140B
#endif
#ifndef GL_UNSIGNED_INT_24_8
    #define GL_UNSIGNED_INT_24_8 0x84FA
#endif
#ifndef GL_DEPTH_STENCIL_ATTACHMENT
    #define GL_DEPTH_STENCIL_ATTACHMENT 0x821A
#endif
#ifndef GL_UNPACK_FLIP_Y_WEBGL
    #define GL_UNPACK_FLIP_Y_WEBGL 0x9240
#endif
// EXT_disjoint_timer_query_webgl2 enums — not guaranteed in <GLES3/gl3.h>.
#ifndef GL_TIME_ELAPSED_EXT
    #define GL_TIME_ELAPSED_EXT 0x88BF
#endif
#ifndef GL_GPU_DISJOINT_EXT
    #define GL_GPU_DISJOINT_EXT 0x8FBB
#endif

namespace esengine {

// =============================================================================
// Helper Conversions
// =============================================================================

namespace {

GLenum toGLFilter(TextureFilter filter) {
    switch (filter) {
    case TextureFilter::Nearest: return GL_NEAREST;
    case TextureFilter::Linear:  return GL_LINEAR;
    default: return GL_LINEAR;
    }
}

/** A texture with a chain samples through it; GL ignores the chain otherwise. */
GLenum toGLMinFilter(const TextureDesc& desc) {
    if (!desc.mipmaps) return toGLFilter(desc.minFilter);
    return desc.minFilter == TextureFilter::Nearest ? GL_NEAREST_MIPMAP_NEAREST : GL_LINEAR_MIPMAP_LINEAR;
}

GLenum toGLWrap(TextureWrap wrap) {
    switch (wrap) {
    case TextureWrap::Repeat:         return GL_REPEAT;
    case TextureWrap::ClampToEdge:    return GL_CLAMP_TO_EDGE;
    case TextureWrap::MirroredRepeat: return GL_MIRRORED_REPEAT;
    default: return GL_REPEAT;
    }
}

void setCapability(GLenum cap, bool enabled) {
    if (enabled) {
        glEnable(cap);
    } else {
        glDisable(cap);
    }
}

GLenum toGLBufferTarget(GfxBufferUsage usage) {
    switch (usage) {
    case GfxBufferUsage::Vertex:  return GL_ARRAY_BUFFER;
    case GfxBufferUsage::Index:   return GL_ELEMENT_ARRAY_BUFFER;
    case GfxBufferUsage::Uniform: return GL_UNIFORM_BUFFER;
    default: return GL_ARRAY_BUFFER;
    }
}

GLenum toGLDataType(GfxDataType type) {
    switch (type) {
    case GfxDataType::Float:         return GL_FLOAT;
    case GfxDataType::Int:           return GL_INT;
    case GfxDataType::UnsignedByte:  return GL_UNSIGNED_BYTE;
    case GfxDataType::UnsignedShort: return GL_UNSIGNED_SHORT;
    case GfxDataType::UnsignedInt:   return GL_UNSIGNED_INT;
    default: return GL_FLOAT;
    }
}

GLenum toGLStencilFunc(GfxStencilFunc func) {
    switch (func) {
    case GfxStencilFunc::Never:    return GL_NEVER;
    case GfxStencilFunc::Less:     return GL_LESS;
    case GfxStencilFunc::Equal:    return GL_EQUAL;
    case GfxStencilFunc::LEqual:   return GL_LEQUAL;
    case GfxStencilFunc::Greater:  return GL_GREATER;
    case GfxStencilFunc::NotEqual: return GL_NOTEQUAL;
    case GfxStencilFunc::GEqual:   return GL_GEQUAL;
    case GfxStencilFunc::Always:   return GL_ALWAYS;
    default: return GL_ALWAYS;
    }
}

GLenum toGLStencilOp(GfxStencilOp op) {
    switch (op) {
    case GfxStencilOp::Keep:     return GL_KEEP;
    case GfxStencilOp::Zero:     return GL_ZERO;
    case GfxStencilOp::Replace:  return GL_REPLACE;
    case GfxStencilOp::Incr:     return GL_INCR;
    case GfxStencilOp::Decr:     return GL_DECR;
    case GfxStencilOp::Invert:   return GL_INVERT;
    case GfxStencilOp::IncrWrap: return GL_INCR_WRAP;
    case GfxStencilOp::DecrWrap: return GL_DECR_WRAP;
    default: return GL_KEEP;
    }
}

struct GLPixelFormatInfo {
    GLenum internalFormat;
    GLenum format;
    GLenum type;
};

/** Whether a data type carries integers a shader reads as integers. */
bool isIntegerAttribute(GfxDataType type) {
    return type == GfxDataType::UnsignedByte || type == GfxDataType::UnsignedShort
        || type == GfxDataType::UnsignedInt || type == GfxDataType::Int;
}

GLPixelFormatInfo toGLPixelFormat(GfxPixelFormat fmt) {
    switch (fmt) {
    case GfxPixelFormat::RGB8:             return { GL_RGB8,              GL_RGB,             GL_UNSIGNED_BYTE };
    case GfxPixelFormat::RGBA8:            return { GL_RGBA8,             GL_RGBA,            GL_UNSIGNED_BYTE };
    case GfxPixelFormat::SRGB8_ALPHA8:     return { GL_SRGB8_ALPHA8,      GL_RGBA,            GL_UNSIGNED_BYTE };
    case GfxPixelFormat::RGBA16F:          return { GL_RGBA16F,           GL_RGBA,            GL_HALF_FLOAT };
    case GfxPixelFormat::RGBA32F:          return { GL_RGBA32F,           GL_RGBA,            GL_FLOAT };
    case GfxPixelFormat::RG16F:            return { GL_RG16F,             GL_RG,              GL_HALF_FLOAT };
    case GfxPixelFormat::R11G11B10F:       return { GL_R11F_G11F_B10F,    GL_RGB,             GL_UNSIGNED_INT_10F_11F_11F_REV };
    case GfxPixelFormat::DepthComponent24: return { GL_DEPTH_COMPONENT24, GL_DEPTH_COMPONENT, GL_UNSIGNED_INT };
    case GfxPixelFormat::Depth24Stencil8:  return { GL_DEPTH24_STENCIL8,  GL_DEPTH_STENCIL,   GL_UNSIGNED_INT_24_8 };
    default:                               return { GL_RGBA8,             GL_RGBA,            GL_UNSIGNED_BYTE };
    }
}

/// GL reads each source row padded up to UNPACK_ALIGNMENT (4 by default) while
/// engine uploads are tightly packed, so a row whose byte count is not 4-aligned
/// has to drop it to 1 — otherwise GL reads past the end of the last row.
struct TightRowScope {
    bool tightened;
    TightRowScope(GfxPixelFormat fmt, u32 width)
        : tightened((static_cast<u64>(width) * gfxBytesPerPixel(fmt)) % 4u != 0) {
        if (tightened) glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    }
    ~TightRowScope() { if (tightened) glPixelStorei(GL_UNPACK_ALIGNMENT, 4); }
};

/**
 * The rows an upload sends, bottom row first when it asks to be flipped. WebGL flips on the way in
 * (UNPACK_FLIP_Y_WEBGL, a browser's own pixel-store state); native GL has no such switch and would upload a picture
 * upside down, so there the rows are reversed into @p scratch first, as the WebGPU backend does. Rows are tight, the
 * layout TightRowScope declares.
 */
class FlippedRows {
public:
    FlippedRows(bool flip, const void* pixels, GfxPixelFormat fmt, u32 width, u32 height, std::vector<u8>& scratch)
        : pixels_(pixels) {
        if (!flip || !pixels || height == 0) return;
#ifdef __EMSCRIPTEN__
        (void)fmt; (void)width; (void)scratch;
        glPixelStorei(GL_UNPACK_FLIP_Y_WEBGL, GL_TRUE);
        set_ = true;
#else
        if (height < 2) return;
        const usize row = static_cast<usize>(width) * gfxBytesPerPixel(fmt);
        scratch.resize(row * height);
        const u8* from = static_cast<const u8*>(pixels);
        for (u32 y = 0; y < height; ++y) std::memcpy(scratch.data() + row * (height - 1 - y), from + row * y, row);
        pixels_ = scratch.data();
#endif
    }
    ~FlippedRows() {
#ifdef __EMSCRIPTEN__
        if (set_) glPixelStorei(GL_UNPACK_FLIP_Y_WEBGL, GL_FALSE);
#endif
    }
    FlippedRows(const FlippedRows&) = delete;
    FlippedRows& operator=(const FlippedRows&) = delete;
    const void* pixels() const { return pixels_; }

private:
    const void* pixels_;
#ifdef __EMSCRIPTEN__
    bool set_ = false;
#endif
};

// Driver mip generation can miss edge texels when levels round down. Build the chain from the full
// upload for byte images with non-power-of-two dimensions, keeping RGB coverage independent of alpha.
bool uploadOddMipChain(const TextureDesc& desc, const void* pixels, bool flipY, std::vector<u8>& uploadScratch) {
    const bool srgb = desc.format == GfxPixelFormat::SRGB8_ALPHA8;
    if (!pixels || desc.layered() || (std::has_single_bit(desc.width) && std::has_single_bit(desc.height)) ||
        (desc.format != GfxPixelFormat::RGB8 && desc.format != GfxPixelFormat::RGBA8 && !srgb)) return false;

    const u32 channels = gfxBytesPerPixel(desc.format);
    const auto format = toGLPixelFormat(desc.format);
    auto* source = static_cast<const u8*>(pixels);
    std::vector<u8> current, next;
    std::vector<mip::MipAxisFootprint> columns, rows;
    u32 width = desc.width, height = desc.height;
    for (GLint level = 1; width > 1 || height > 1; ++level) {
        const u32 w = std::max(1u, width / 2), h = std::max(1u, height / 2);
        next.resize(static_cast<usize>(w) * h * channels);
        mip::mipAxisFootprints(width, columns);
        mip::mipAxisFootprints(height, rows);
        if (srgb) mip::filterByteMip<4, true>(source, width, height, next.data(), columns, rows);
        else if (channels == 4) mip::filterByteMip<4, false>(source, width, height, next.data(), columns, rows);
        else mip::filterByteMip<3, false>(source, width, height, next.data(), columns, rows);
        const TightRowScope rowLayout(desc.format, w);
        const FlippedRows upload(flipY, next.data(), desc.format, w, h, uploadScratch);
        glTexImage2D(GL_TEXTURE_2D, level, static_cast<GLint>(format.internalFormat), static_cast<GLsizei>(w),
                     static_cast<GLsizei>(h), 0, format.format, format.type, upload.pixels());
        current.swap(next);
        source = current.data();
        width = w;
        height = h;
    }
    return true;
}

GLenum toGLCompressedFormat(GfxCompressedFormat fmt) {
    switch (fmt) {
    case GfxCompressedFormat::ETC2_RGB8:  return GL_COMPRESSED_RGB8_ETC2;
    case GfxCompressedFormat::ETC2_RGBA8: return GL_COMPRESSED_RGBA8_ETC2_EAC;
    case GfxCompressedFormat::ASTC_4x4:   return GL_COMPRESSED_RGBA_ASTC_4x4_KHR;
    case GfxCompressedFormat::ASTC_8x8:   return GL_COMPRESSED_RGBA_ASTC_8x8_KHR;
    case GfxCompressedFormat::S3TC_DXT1:  return GL_COMPRESSED_RGBA_S3TC_DXT1_EXT;
    case GfxCompressedFormat::S3TC_DXT5:  return GL_COMPRESSED_RGBA_S3TC_DXT5_EXT;
    case GfxCompressedFormat::ETC2_RGBA8_SRGB: return GL_COMPRESSED_SRGB8_ALPHA8_ETC2_EAC;
    case GfxCompressedFormat::ASTC_4x4_SRGB:   return GL_COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR;
    case GfxCompressedFormat::S3TC_DXT5_SRGB:  return GL_COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT;
    default:                              return GL_COMPRESSED_RGBA8_ETC2_EAC;
    }
}

// GLES3-correct extension probe (glGetString(GL_EXTENSIONS) returns null on a
// core profile). Emscripten exposes WebGL extensions here under GL-style names.
#ifdef __EMSCRIPTEN__
// OES_draw_buffers_indexed is not in Emscripten's GL layer: the one call it is needed for goes to the context directly.
// The extension object is kept on the context, and a context that is lost and restored keeps that object while the object
// stops working: every call on it does nothing. Forgotten on a loss, it is asked for again on the context that comes back.
EM_JS(void, es_gl_forget_indexed_blend, (), {
    if (GLctx) GLctx.esIndexedBlend = null;
});
EM_JS(void, es_gl_surface_blend, (int off), {
    var ctx = GLctx;
    var ext = ctx && (ctx.esIndexedBlend || (ctx.esIndexedBlend = ctx.getExtension('OES_draw_buffers_indexed')));
    if (!ext) return;
    if (off) { ext.disableiOES(ctx.BLEND, 1); ext.disableiOES(ctx.BLEND, 2); }
    else { ext.enableiOES(ctx.BLEND, 1); ext.enableiOES(ctx.BLEND, 2); }
});
// The first draw buffer's colour mask alone: masked for the surface pass's draw, which keeps the colour attachment bound so a cut-out's
// alpha-to-coverage reads its own colour output (with the slot NONE, ANGLE's D3D11 took the coverage from the surface record's alpha);
// given back the global mask (rgba bits 1, 2, 4, 8) otherwise.
EM_JS(void, es_gl_mask_first, (int masked, int bits), {
    var ctx = GLctx;
    var ext = ctx && (ctx.esIndexedBlend || (ctx.esIndexedBlend = ctx.getExtension('OES_draw_buffers_indexed')));
    if (!ext) return;
    for (var i = 0; i < 4; i += 3) {
        ext.colorMaskiOES(i, !masked && (bits & 1) != 0, !masked && (bits & 2) != 0,
                             !masked && (bits & 4) != 0, !masked && (bits & 8) != 0);
    }
});
#endif

bool glExtensionPresent(const char* name) {
    GLint count = 0;
    glGetIntegerv(GL_NUM_EXTENSIONS, &count);
    for (GLint i = 0; i < count; ++i) {
        const char* ext = reinterpret_cast<const char*>(glGetStringi(GL_EXTENSIONS, static_cast<GLuint>(i)));
        if (ext && std::strcmp(ext, name) == 0) return true;
    }
    return false;
}


/**
 * How far the bound texture is sharpened where it is seen at a slant. A mipmapped texture is averaged to the footprint's longer side, so a
 * floor, a hair card or a sleeve seen edge-on washes out; with this the sampler takes extra samples along the long side instead.
 * WebGL2 has it as an extension and an extension may be absent, so it is asked once and left alone where it is not there.
 */
void setAnisotropy(const TextureDesc& desc, bool mipped, GLenum target = GL_TEXTURE_2D) {
    static const GLfloat kMax = [] {
        constexpr GLenum kMaxAnisotropy = 0x84FF;  // GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT
        if (!(glExtensionPresent("GL_EXT_texture_filter_anisotropic") || glExtensionPresent("EXT_texture_filter_anisotropic"))) return 1.0f;
        GLfloat v = 1.0f;
        glGetFloatv(kMaxAnisotropy, &v);
        return v < 1.0f ? 1.0f : v;
    }();
    if (kMax <= 1.0f) return;
    constexpr GLenum kTextureMaxAnisotropy = 0x84FE;  // GL_TEXTURE_MAX_ANISOTROPY_EXT
    const bool linear = desc.minFilter != TextureFilter::Nearest && desc.magFilter != TextureFilter::Nearest;
    glTexParameterf(target, kTextureMaxAnisotropy, (mipped && linear) ? (kMax < 16.0f ? kMax : 16.0f) : 1.0f);
}

std::string readShaderInfoLog(GLuint shader) {
    GLint logLength = 0;
    glGetShaderiv(shader, GL_INFO_LOG_LENGTH, &logLength);
    if (logLength <= 0) return {};
    std::string log(static_cast<size_t>(logLength), '\0');
    glGetShaderInfoLog(shader, logLength, nullptr, log.data());
    // Drop the trailing NUL glGetShaderInfoLog writes inside the buffer.
    if (!log.empty() && log.back() == '\0') log.pop_back();
    return log;
}

std::string readProgramInfoLog(GLuint program) {
    GLint logLength = 0;
    glGetProgramiv(program, GL_INFO_LOG_LENGTH, &logLength);
    if (logLength <= 0) return {};
    std::string log(static_cast<size_t>(logLength), '\0');
    glGetProgramInfoLog(program, logLength, nullptr, log.data());
    if (!log.empty() && log.back() == '\0') log.pop_back();
    return log;
}

}  // namespace

// =============================================================================
// Lifecycle
// =============================================================================

void GLDevice::resetDrawStateCaches() {
    for (i8& state : cap_state_) state = -1;
    depth_mask_ = -1;
    color_mask_ = -1;
    stencil_mask_ = -1;
    stencil_test_state_.reset();
    stencil_ops_.reset();
    scissor_rect_.reset();
    uniform_bound_.clear();
}

void GLDevice::setCap(Cap cap, u32 glCap, bool enabled) {
    const i8 want = enabled ? 1 : 0;
    if (cap_state_[cap] == want) return;
    cap_state_[cap] = want;
    setCapability(static_cast<GLenum>(glCap), enabled);
}

void GLDevice::init() {
    float_targets_ = -1;
    framebuffer_complete_.clear();
    glEnable(GL_DEPTH_TEST);
    // GL's own default, stated because the second backend states it too: a rule
    // one backend declares and the other inherits can drift with neither saying so.
    glDepthFunc(GL_LESS);
    glEnable(GL_BLEND);
    glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
    // Depth test and blend were just turned on, but a new context knows nothing the old one was told: nothing is assumed held.
    resetDrawStateCaches();
    captureDeviceIdentity();
#ifdef __EMSCRIPTEN__
    // Runs of mesh draws as one call: a scene's draws mostly differ by nothing but their geometry's range and their records,
    // and each was a call of its own with a block bound for it. Before any program is assembled, which reads the same answer.
    {
        const EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx = emscripten_webgl_get_current_context();
        multi_draw_ = ctx != 0 && emscripten_webgl_enable_WEBGL_multi_draw(ctx);
        glslMultiDraw() = multi_draw_;
        sample_variables_ = ctx != 0 && emscripten_webgl_enable_extension(ctx, "OES_sample_variables");
    }
#endif
#ifdef __EMSCRIPTEN__
    GLint drawBuffers = 0, colorAttachments = 0;
    glGetIntegerv(GL_MAX_DRAW_BUFFERS, &drawBuffers);
    glGetIntegerv(GL_MAX_COLOR_ATTACHMENTS, &colorAttachments);
    // No colour checkpoints through Direct3D: ANGLE recompiles each program on the draw thread for a second output
    // (seconds per program).
    color_checkpoints_supported_ = !loop_floor_ && drawBuffers >= 4 && colorAttachments >= 4;
#endif
    ES_LOG_DEBUG("GLDevice initialized");
}

void GLDevice::captureDeviceIdentity() {
    std::string vendor = getString(GfxStringName::Vendor);
    std::string renderer = getString(GfxStringName::Renderer);
#ifdef __EMSCRIPTEN__
    // On the web GL_VENDOR/GL_RENDERER are MASKED — every Mac answers "WebKit
    // WebGL", which names a browser, not a GPU. The real strings sit behind an
    // extension that must be enabled before its enums resolve.
    constexpr GLenum UNMASKED_VENDOR = 0x9245;
    constexpr GLenum UNMASKED_RENDERER = 0x9246;
    // A composing draw (water, glass) writes the surface record unblended while it blends its colour: see applySurfaceBlend.
    indexed_blend_ = emscripten_webgl_enable_extension(emscripten_webgl_get_current_context(), "OES_draw_buffers_indexed") ? 1 : 0;
    if (emscripten_webgl_enable_extension(emscripten_webgl_get_current_context(),
                                          "WEBGL_debug_renderer_info")) {
        const char* v = reinterpret_cast<const char*>(glGetString(UNMASKED_VENDOR));
        const char* r = reinterpret_cast<const char*>(glGetString(UNMASKED_RENDERER));
        // Kept only when the driver actually answered: a browser that refuses
        // the extension leaves the masked pair, which is worse than nothing only
        // if it is silently replaced by an empty string.
        if (v && *v) vendor = v;
        if (r && *r) renderer = r;
    }
#endif
    loop_floor_ = renderer.find("Direct3D") != std::string::npos;
    // Asked while the answer still exists: glGetString returns null on a lost
    // context, so a report assembled after the loss would name no driver.
    setDeviceIdentity("WebGL2", std::move(vendor), std::move(renderer),
                      getString(GfxStringName::Version));
}

void GLDevice::onDeviceLost() {
    screen_pending_present_ = false;
#ifdef __EMSCRIPTEN__
    // Without this, the surface pass's mask on the first draw buffer did nothing after a restore, and the albedo it writes for the
    // G-buffer landed in the picture: an effect reading the G-buffer (outline, SSR, SSGI, contact shadows) left a flat, unlit frame.
    es_gl_forget_indexed_blend();
    // Only where the context is CONFIRMED gone: on a lost one these are silent
    // no-ops that still free the host's wrapper — its tables are global, so a
    // dead context otherwise leaks every id it minted. On a live one they delete.
    const EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx = emscripten_webgl_get_current_context();
    const bool contextLost = ctx != 0 && emscripten_is_webgl_context_lost(ctx);
    // The checkpoint belongs to its framebuffer. Drop these transient handles
    // before the framebuffers can be released while their backend names are lost.
    for (const auto& [id, checkpoint] : color_checkpoints_) {
        if (!contextLost) setName(texture_names_, static_cast<u32>(checkpoint.color), 0);
        deleteTexture(checkpoint.color);
    }
    color_checkpoints_.clear();
    current_checkpoint_ = nullptr;
    // A frame fence belongs to this context generation. Once lost it must
    // never reach framePending() or endFrame() on the restored context.
    if (contextLost && frame_fence_) glDeleteSync(static_cast<GLsync>(frame_fence_));
    frame_fence_ = nullptr;
    if (!contextLost) return;

    for (usize id = 0; id < buffer_names_.size(); ++id) {
        GLuint name = buffer_names_[id];
        if (name) glDeleteBuffers(1, &name);
    }
    for (usize id = 0; id < texture_names_.size(); ++id) {
        GLuint name = texture_names_[id];
        if (!name) continue;
        if (isRenderbuffer(static_cast<u32>(id))) glDeleteRenderbuffers(1, &name);
        else glDeleteTextures(1, &name);
    }
    for (usize id = 0; id < framebuffer_names_.size(); ++id) {
        GLuint name = framebuffer_names_[id];
        if (name) glDeleteFramebuffers(1, &name);
    }
    for (auto& [id, resolve] : framebuffer_resolve_) {
        if (resolve.destFbo) glDeleteFramebuffers(1, &resolve.destFbo);
    }
    for (auto& [id, shaders] : pending_programs_) {
        glDeleteShader(shaders.vertex);
        glDeleteShader(shaders.fragment);
    }
    for (usize id = 0; id < program_names_.size(); ++id) {
        if (program_names_[id]) glDeleteProgram(program_names_[id]);
    }
    for (usize id = 0; id < query_names_.size(); ++id) {
        GLuint name = query_names_[id];
        if (name) glDeleteQueries(1, &name);
    }
    for (auto& [id, cache] : vaos_) {
        if (cache.vao) glDeleteVertexArrays(1, &cache.vao);
    }
    for (auto& [id, program] : feedback_programs_) {
        if (program.name) glDeleteProgram(program.name);
    }
    if (feedback_vao_) glDeleteVertexArrays(1, &feedback_vao_);
    if (feedback_object_) glDeleteTransformFeedbacks(1, &feedback_object_);
#else
    frame_fence_ = nullptr;
#endif
}

bool GLDevice::recreateDevice() {
#ifdef __EMSCRIPTEN__
    // There is no device to build: the browser restores the context on the same
    // handle, and until it does there is nothing to do but wait.
    const EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx = emscripten_webgl_get_current_context();
    if (ctx == 0 || emscripten_is_webgl_context_lost(ctx)) return false;
    // A restored context has no extension enabled, and the probes in init() read what is SUPPORTED: the float targets of an HDR
    // frame would be judged renderable and every one of them come back incomplete. The hosts register the context with every
    // extension enabled (enableExtensionsByDefault), so the restored one is given them all again first.
    if (char* names = emscripten_webgl_get_supported_extensions()) {
        for (char* name = names; *name;) {
            char* end = name;
            while (*end && *end != ' ') ++end;
            const char next = *end;
            *end = '\0';
            if (end != name) emscripten_webgl_enable_extension(ctx, name);
            name = next ? end + 1 : end;
        }
        free(names);
    }
    if (multi_draw_) multi_draw_ = emscripten_webgl_enable_WEBGL_multi_draw(ctx);
#endif
    // Every name belonged to the old context. The registry rebuilds each object
    // behind its id; nothing here survives but the maps' shape.
    buffer_names_.clear();
    texture_names_.clear();
    array_names_.clear();
    volume_names_.clear();
    program_names_.clear();
    pending_programs_.clear();
    unrequested_programs_.clear();
    failed_programs_.clear();
    checkpoint_programs_.clear();
    checkpoint_program_bound_ = false;
    current_checkpoint_ = nullptr;
    framebuffer_names_.clear();
    query_names_.clear();
    framebuffer_resolve_.clear();
    vaos_.clear();
    last_vao_ = nullptr;
    // Kept with their sources: each is linked again on the new context when it is next run.
    for (auto& [id, program] : feedback_programs_) program.name = 0;
    feedback_vao_ = 0;
    feedback_object_ = 0;
    readbacks_.clear();
    max_samples_ = 0;
    // A timer query in flight was begun on the old context, so the timings are
    // disjoint; the extension itself is enabled per context and must be again.
    timer_query_state_ = 0;
    timer_disjoint_pending_ = true;

    resetStateCache();
    init();
    return true;
}

void GLDevice::resetStateCache() {
    current_pipeline_id_ = 0;
    current_stencil_mode_ = GfxStencilMode::Off;
    current_program_name_ = 0;
    current_blend_ = static_cast<BlendMode>(0xFF);
    current_layout_ = 0;
    active_texture_unit_ = 0;
    for (u32 i = 0; i < kTextureSlots; ++i) bound_texture_[i] = 0;
    for (u32 slot = 0; slot < MAX_VERTEX_BUFFER_SLOTS; ++slot) {
        pending_vbo_[slot] = 0;
        pending_vbo_offset_[slot] = 0;
    }
    pending_ibo_ = 0;
    bound_vao_ = 0;
    scissor_test_ = -1;
    current_depth_bias_ = 0;
    current_depth_bias_units_ = 0;
    alpha_to_coverage_ = -1;
    depth_func_set_ = false;
    cull_front_ = -1;
    surface_blend_off_ = false;
    first_masked_ = false;
    current_framebuffer_ = 0;
    timer_query_state_ = 0;
    resetDrawStateCaches();
}

void GLDevice::shutdown() {
    // Timer queries belong to the device; the frame timer only keeps their ids.
    for (u32& query : query_names_) {
        if (query) glDeleteQueries(1, &query);
        query = 0;
    }
    query_names_.clear();
    for (auto& entry : readbacks_) releaseReadback(entry.second, true);
    readbacks_.clear();
    ES_LOG_INFO("GLDevice shutdown");
}

bool GLDevice::pollDeviceLost() {
    if (!isDeviceUsable()) return false;
#ifdef __EMSCRIPTEN__
    // Ask the context directly, by the current handle (0 reports lost), since a late listener never fires.
    const EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx = emscripten_webgl_get_current_context();
    if (ctx != 0 && emscripten_is_webgl_context_lost(ctx)) {
        markDeviceLost(GfxDeviceLostReason::ContextLost,
                       "WebGL reports the context is lost", "pollDeviceLost");
        return true;
    }
#endif
    return false;
}

bool GLDevice::isRenderbuffer(u32 textureId) const {
    const TextureDesc* desc = textureDesc(TextureHandle{textureId});
    return desc && desc->samples > 1;
}

// =============================================================================
// Viewport & Clear
// =============================================================================

void GLDevice::setViewport(i32 x, i32 y, u32 w, u32 h) {
    viewport_ = {x, y, w, h};
    glViewport(x, y, static_cast<GLsizei>(w), static_cast<GLsizei>(h));
}

void GLDevice::setClearColor(f32 r, f32 g, f32 b, f32 a) {
    glClearColor(r, g, b, a);
}

void GLDevice::setClearStencil(i32 value) {
    glClearStencil(value);
}

void GLDevice::clear(bool color, bool depth, bool stencil) {
    GLbitfield mask = 0;
    if (color)   mask |= GL_COLOR_BUFFER_BIT;
    if (depth)   mask |= GL_DEPTH_BUFFER_BIT;
    if (stencil) mask |= GL_STENCIL_BUFFER_BIT;
    if (mask == 0) return;

    // Open write masks for load-op clears and drop the cached pipeline; the scissor is kept.
    if (color)   setColorMask(true, true, true, true);
    if (depth)   setDepthWrite(true);
    if (stencil) setStencilMask(0xFF);
    glClear(mask);
    invalidatePipelineCache();
}

// =============================================================================
// Blend State
// =============================================================================

void GLDevice::setBlendEnabled(bool enabled) {
    // Enable/Disable without an index sets every draw buffer: the surface record's own state is gone with it. So while that record's blending is
    // off, asking for what the context holds still has to be made, and only the ask that changes nothing anywhere is skipped.
    if (cap_state_[kCapBlend] == (enabled ? 1 : 0) && !surface_blend_off_) return;
    setCapability(GL_BLEND, enabled);
    cap_state_[kCapBlend] = enabled ? 1 : 0;
    surface_blend_off_ = false;
}

void GLDevice::setBlendMode(BlendMode mode, bool layerAlpha) {
    const bool addsOnly = layerAlpha && (mode == BlendMode::Additive || mode == BlendMode::PmaAdditive);
    if (mode == current_blend_ && addsOnly == current_blend_adds_only_) return;
    const auto equationOf = [](BlendMode blend) -> GLenum {
        if (blend == BlendMode::Lighten) return GL_MAX;
        if (blend == BlendMode::Darken) return GL_MIN;
        return GL_FUNC_ADD;
    };
    const GLenum equation = equationOf(mode);
    // Most modes change only the factors. An invalidated cache must still
    // install the equation before the first draw.
    if (current_blend_ == static_cast<BlendMode>(0xFF) || equation != equationOf(current_blend_)) {
        glBlendEquation(equation);
    }
    current_blend_ = mode;
    current_blend_adds_only_ = addsOnly;
    if (addsOnly) {
        glBlendFuncSeparate(mode == BlendMode::Additive ? GL_SRC_ALPHA : GL_ONE, GL_ONE, GL_ZERO, GL_ONE);
        return;
    }
    switch (mode) {
    case BlendMode::Normal:
        glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        break;
    case BlendMode::Additive:
        glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE, GL_ONE, GL_ONE);
        break;
    case BlendMode::Multiply:
        glBlendFuncSeparate(GL_DST_COLOR, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        break;
    case BlendMode::Screen:
        glBlendFuncSeparate(GL_ONE, GL_ONE_MINUS_SRC_COLOR, GL_ONE, GL_ONE_MINUS_SRC_COLOR);
        break;
    case BlendMode::PremultipliedAlpha:
        glBlendFuncSeparate(GL_ONE, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        break;
    case BlendMode::PmaAdditive:
        glBlendFuncSeparate(GL_ONE, GL_ONE, GL_ONE, GL_ONE);
        break;
    case BlendMode::Lighten:
    case BlendMode::Darken:
        glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE);
        break;
    case BlendMode::Overlay:
        glBlendFuncSeparate(GL_DST_COLOR, GL_SRC_COLOR, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        break;
    case BlendMode::None:
        // Set a default blend for None pipelines too, keeping the cache honest.
        glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        break;
    }

}

// =============================================================================
// Depth State
// =============================================================================

void GLDevice::setDepthTest(bool enabled) {
    setCap(kCapDepthTest, GL_DEPTH_TEST, enabled);
}

void GLDevice::setDepthWrite(bool enabled) {
    const i8 want = enabled ? 1 : 0;
    if (depth_mask_ == want) return;
    depth_mask_ = want;
    glDepthMask(enabled ? GL_TRUE : GL_FALSE);
}

// =============================================================================
// Stencil State
// =============================================================================

void GLDevice::setStencilTest(bool enabled) {
    setCap(kCapStencilTest, GL_STENCIL_TEST, enabled);
}

void GLDevice::setStencilFunc(GfxStencilFunc func, i32 ref, u32 mask) {
    const StencilTestState state{func, ref, mask};
    if (stencil_test_state_ == state) return;
    stencil_test_state_ = state;
    glStencilFunc(toGLStencilFunc(func), ref, mask);
}

void GLDevice::setStencilOp(GfxStencilOp sfail, GfxStencilOp dpfail, GfxStencilOp dppass) {
    const std::array ops{sfail, dpfail, dppass};
    if (stencil_ops_ == ops) return;
    stencil_ops_ = ops;
    glStencilOp(toGLStencilOp(sfail), toGLStencilOp(dpfail), toGLStencilOp(dppass));
}

void GLDevice::setStencilMask(u32 mask) {
    if (stencil_mask_ == static_cast<i64>(mask)) return;
    stencil_mask_ = static_cast<i64>(mask);
    glStencilMask(mask);
}

void GLDevice::setColorMask(bool r, bool g, bool b, bool a) {
    const i16 bits = static_cast<i16>((r ? 1 : 0) | (g ? 2 : 0) | (b ? 4 : 0) | (a ? 8 : 0));
    if (color_mask_ == bits) return;
    color_mask_ = bits;
    glColorMask(r ? GL_TRUE : GL_FALSE, g ? GL_TRUE : GL_FALSE,
                b ? GL_TRUE : GL_FALSE, a ? GL_TRUE : GL_FALSE);
    // Every draw buffer's mask, the first one's too.
    first_masked_ = false;
}

// =============================================================================
// Scissor State
// =============================================================================

void GLDevice::setScissorTest(bool enabled) {
    const int want = enabled ? 1 : 0;
    if (scissor_test_ == want) return;  // DrawList toggles this every draw; most are no-ops
    scissor_test_ = want;
    setCapability(GL_SCISSOR_TEST, enabled);
}

void GLDevice::setScissor(i32 x, i32 y, i32 w, i32 h) {
    const std::array rect{x, y, w, h};
    if (scissor_rect_ == rect) return;
    glScissor(x, y, w, h);
    // Negative dimensions are rejected by GL and leave its rectangle unchanged.
    if (w >= 0 && h >= 0) scissor_rect_ = rect;
}

// =============================================================================
// Culling
// =============================================================================

void GLDevice::setCulling(bool enabled) {
    setCap(kCapCull, GL_CULL_FACE, enabled);
}

void GLDevice::setCullFace(bool front) {
    // Set at every change of pipeline that culls, and nearly always to what it was: a GL call into the browser each time.
    if (static_cast<i8>(front) == cull_front_) return;
    glCullFace(front ? GL_FRONT : GL_BACK);
    cull_front_ = static_cast<i8>(front);
}

// =============================================================================
// Shader Program
// =============================================================================

namespace {

/// A program that held the page for this long is named in the log, so a hitch has a culprit.
constexpr double kSlowProgramMs = 40.0;

double msSince(std::chrono::steady_clock::time_point start) {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
}

/// The `#define`s a program was assembled with (its feature set), the only name a source string carries.
std::string describeProgram(const char* fragmentSrc, usize vertexBytes, usize fragmentBytes) {
    std::string defines;
    if (fragmentSrc) {
        const char* p = fragmentSrc;
        for (int lines = 0; *p && lines < 200 && defines.size() < 160; ++lines) {
            const char* end = std::strchr(p, '\n');
            const usize len = end ? static_cast<usize>(end - p) : std::strlen(p);
            if (len > 8 && std::strncmp(p, "#define ", 8) == 0) {
                std::string name(p + 8, len - 8);
                const usize cut = name.find_first_of(" \r\t");
                if (cut != std::string::npos) name.resize(cut);
                if (!defines.empty()) defines += ',';
                defines += name;
            }
            if (!end) break;
            p = end + 1;
        }
    }
    // A few of its own uniforms name the shader where sizes and defines do not: u_seaColor is the sea, u_bloomThreshold the bloom.
    std::string uniforms;
    if (fragmentSrc) {
        int named = 0;
        for (const char* p = std::strstr(fragmentSrc, "uniform "); p && named < 4; p = std::strstr(p + 8, "uniform ")) {
            const char* name = std::strstr(p, " u_");
            const char* end = name ? std::strpbrk(name + 1, " ;[\n") : nullptr;
            if (!name || !end || end - name > 40 || std::memchr(p, '\n', static_cast<usize>(name - p))) continue;
            if (!uniforms.empty()) uniforms += ',';
            uniforms.append(name + 1, static_cast<usize>(end - name - 1));
            ++named;
        }
    }
    return "vs " + std::to_string(vertexBytes) + "B, fs " + std::to_string(fragmentBytes) + "B, defines [" + defines + "]"
        + (uniforms.empty() ? std::string() : ", uniforms [" + uniforms + "]");
}

}  // namespace

bool GLDevice::backendCreateProgram(u32 id, const GfxShaderSource& source,
                                    const GfxAttribBinding* bindings, u32 bindingCount,
                                    std::string* outLog, GfxShaderStage* outFailedStage) {
    if (source.deferLink && source.linkOnDemand && source.language == GfxShaderLanguage::GLSL_ES300) {
        unrequested_programs_.insert(id);
        if (outFailedStage) *outFailedStage = GfxShaderStage::None;
        return true;
    }
    if (color_checkpoints_supported_ && source.language == GfxShaderLanguage::GLSL_ES300 && source.fragmentSrc) {
        const std::string mirrored = resource::ShaderParser::mirrorFragmentColor(source.fragmentSrc);
        if (!mirrored.empty()) {
            auto variant = source;
            variant.fragmentSrc = mirrored.c_str();
            if (compileProgram(id, variant, bindings, bindingCount, nullptr, nullptr, /*optional=*/true)) {
                checkpoint_programs_.insert(id);
                return true;
            }
        }
    }
    return compileProgram(id, source, bindings, bindingCount, outLog, outFailedStage, /*optional=*/false);
}

bool GLDevice::compileProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* bindings,
                             u32 bindingCount, std::string* outLog, GfxShaderStage* outFailedStage, bool optional) {
    if (source.language != GfxShaderLanguage::GLSL_ES300) {
        if (outLog) *outLog = "GLDevice compiles GLSL ES 300 only (got another language)";
        if (outFailedStage) *outFailedStage = GfxShaderStage::Vertex;
        ES_LOG_ERROR("GLDevice::createProgram: unsupported shader language");
        return false;
    }
    const std::string flooredVertex = loop_floor_ ? gfx::floorConstantLoops(source.vertexSrc) : std::string();
    const std::string flooredFragment = loop_floor_ ? gfx::floorConstantLoops(source.fragmentSrc) : std::string();
    const char* vertexSrc = loop_floor_ ? flooredVertex.c_str() : source.vertexSrc;
    const char* fragmentSrc = loop_floor_ ? flooredFragment.c_str() : source.fragmentSrc;
    const auto createStart = std::chrono::steady_clock::now();
    auto setFailure = [&](GfxShaderStage stage, std::string&& log) {
        if (outLog) *outLog = std::move(log);
        if (outFailedStage) *outFailedStage = stage;
    };

    // Deferred: compile and link are queued with no question asked in between, and the first thing that needs the program asks. A driver that
    // compiles on its own threads (ANGLE does, once the page does not wait) then works on every program asked for in the meantime at once.
    const bool defer = source.deferLink;
    GLuint vertexShader = glCreateShader(GL_VERTEX_SHADER);
    glShaderSource(vertexShader, 1, &vertexSrc, nullptr);
    glCompileShader(vertexShader);

    GLint success = 0;
    if (!defer) glGetShaderiv(vertexShader, GL_COMPILE_STATUS, &success);
    if (!defer && !success) {
        std::string log = readShaderInfoLog(vertexShader);
        if (!optional) ES_LOG_ERROR("Vertex shader compilation failed: {}", log);
        setFailure(GfxShaderStage::Vertex, std::move(log));
        glDeleteShader(vertexShader);
        return false;
    }

    GLuint fragmentShader = glCreateShader(GL_FRAGMENT_SHADER);
    glShaderSource(fragmentShader, 1, &fragmentSrc, nullptr);
    glCompileShader(fragmentShader);

    if (!defer) glGetShaderiv(fragmentShader, GL_COMPILE_STATUS, &success);
    if (!defer && !success) {
        std::string log = readShaderInfoLog(fragmentShader);
        if (!optional) ES_LOG_ERROR("Fragment shader compilation failed: {}", log);
        setFailure(GfxShaderStage::Fragment, std::move(log));
        glDeleteShader(vertexShader);
        glDeleteShader(fragmentShader);
        return false;
    }

    GLuint program = glCreateProgram();
    glAttachShader(program, vertexShader);
    glAttachShader(program, fragmentShader);

    for (u32 i = 0; i < bindingCount; ++i) {
        glBindAttribLocation(program, bindings[i].index, bindings[i].name);
    }

    glLinkProgram(program);

    if (defer) {
        pending_programs_[id] = PendingProgram{vertexShader, fragmentShader,
            describeProgram(fragmentSrc, std::strlen(vertexSrc), std::strlen(fragmentSrc))};
        if (outFailedStage) *outFailedStage = GfxShaderStage::None;
        setName(program_names_, id, program);
        return true;
    }

    glGetProgramiv(program, GL_LINK_STATUS, &success);
    if (!success) {
        std::string log = readProgramInfoLog(program);
        if (!optional) ES_LOG_ERROR("Shader program linking failed: {}", log);
        setFailure(GfxShaderStage::Link, std::move(log));
        glDeleteShader(vertexShader);
        glDeleteShader(fragmentShader);
        glDeleteProgram(program);
        return false;
    }

    glDeleteShader(vertexShader);
    glDeleteShader(fragmentShader);

    if (const double ms = msSince(createStart); ms >= kSlowProgramMs) {
        ES_LOG_WARN("Slow shader program {} ({:.0f} ms, compiled in place): {}", id, ms,
                    describeProgram(fragmentSrc, std::strlen(vertexSrc), std::strlen(fragmentSrc)));
    }

    if (outFailedStage) *outFailedStage = GfxShaderStage::None;
    setName(program_names_, id, program);
    return true;
}

bool GLDevice::requestProgram(u32 id) {
    if (unrequested_programs_.empty() || !unrequested_programs_.erase(id)) return true;
    const auto* original = resourceRecords().programs.find(id);
    if (!original) return false;
    std::vector<GfxAttribBinding> bindings;
    for (const auto& [location, name] : original->attribBindings) bindings.push_back({location, name.c_str()});
    GfxShaderSource source{original->language, original->vertex.c_str(), original->fragment.c_str(), /*deferLink=*/true};
    if (backendCreateProgram(id, source, bindings.data(), static_cast<u32>(bindings.size()), nullptr, nullptr)) return true;
    failed_programs_.insert(id);
    return false;
}

u32 GLDevice::programName(u32 id) {
    if (backendProgramPending(id)) backendFinishProgram(id);
    return nameOf(program_names_, id);
}

bool GLDevice::backendFinishProgram(u32 id) {
    if (!requestProgram(id)) return false;
    auto it = pending_programs_.find(id);
    if (it == pending_programs_.end()) return nameOf(program_names_, id) != 0;
    const PendingProgram shaders = it->second;
    pending_programs_.erase(it);
    const GLuint program = nameOf(program_names_, id);
    GLint success = 0;
    const auto waitStart = std::chrono::steady_clock::now();
    glGetProgramiv(program, GL_LINK_STATUS, &success);
    if (const double ms = msSince(waitStart); ms >= kSlowProgramMs) {
        ES_LOG_WARN("Slow shader program {} ({:.0f} ms waited for at its first use): {}", id, ms, shaders.label);
    }
    if (!success) {
        if (checkpoint_programs_.erase(id)) {
            // A custom shader can use an output or control flow that cannot
            // be mirrored. Retry its original source and keep that view on
            // the resolved-colour path if the program writes to the scene.
            glDeleteShader(shaders.vertex);
            glDeleteShader(shaders.fragment);
            glDeleteProgram(program);
            setName(program_names_, id, 0);
            if (const auto* original = resourceRecords().programs.find(id)) {
                std::vector<GfxAttribBinding> bindings;
                for (const auto& [location, name] : original->attribBindings) {
                    bindings.push_back({location, name.c_str()});
                }
                GfxShaderSource source{original->language, original->vertex.c_str(), original->fragment.c_str()};
                if (compileProgram(id, source, bindings.data(), static_cast<u32>(bindings.size()), nullptr, nullptr, false)) {
                    notifyProgramLinked(id);
                    return true;
                }
            }
            failed_programs_.insert(id);
            return false;
        }
        // Only now does anyone ask why: the stage that refused, then the link.
        GLint vertexOk = 0, fragmentOk = 0;
        glGetShaderiv(shaders.vertex, GL_COMPILE_STATUS, &vertexOk);
        glGetShaderiv(shaders.fragment, GL_COMPILE_STATUS, &fragmentOk);
        std::string why;
        if (!vertexOk) why += "vertex: " + readShaderInfoLog(shaders.vertex) + " ";
        if (!fragmentOk) why += "fragment: " + readShaderInfoLog(shaders.fragment) + " ";
        why += readProgramInfoLog(program);
        ES_LOG_ERROR("Deferred shader program {} failed to link: {}", id, why);
        glDeleteShader(shaders.vertex);
        glDeleteShader(shaders.fragment);
        glDeleteProgram(program);
        setName(program_names_, id, 0);
        failed_programs_.insert(id);
        return false;
    }
    glDeleteShader(shaders.vertex);
    glDeleteShader(shaders.fragment);
    notifyProgramLinked(id);
    return true;
}

u32 GLDevice::backendPendingProgramCount() {
    if (pending_programs_.empty()) return 0;
    // Finishing erases from the map, so the ids are taken first.
    std::vector<u32> ids;
    ids.reserve(pending_programs_.size());
    for (const auto& entry : pending_programs_) ids.push_back(entry.first);
    u32 compiling = 0;
    for (const u32 id : ids) {
        if (!backendProgramReady(id) && !failed_programs_.count(id)) ++compiling;
    }
    return compiling;
}

std::string GLDevice::backendPendingProgramLabels() {
    std::string out;
    for (const auto& [id, shaders] : pending_programs_) {
        if (failed_programs_.count(id)) continue;
        out += std::to_string(id) + ' ' + shaders.label + '\n';
    }
    return out;
}

bool GLDevice::backendProgramReady(u32 id) {
    if (failed_programs_.count(id) || !requestProgram(id)) return false;
    if (!pending_programs_.count(id)) return true;
#ifdef __EMSCRIPTEN__
    if (completion_status_ == 0) {
        const EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx = emscripten_webgl_get_current_context();
        completion_status_ = (ctx && emscripten_webgl_enable_extension(ctx, "KHR_parallel_shader_compile")) ? 1 : 2;
    }
    if (completion_status_ == 1) {
        // The browser's answer to "is it done", which does not make the page wait for it.
        constexpr GLenum kCompletionStatus = 0x91B1;
        GLint done = 0;
        glGetProgramiv(nameOf(program_names_, id), kCompletionStatus, &done);
        if (!done) return false;
    }
#endif
    // Done (or no way to tell, in which case the wait is the same one a draw would have made): finishing it now costs nothing.
    return backendFinishProgram(id);
}

void GLDevice::backendDeleteProgram(u32 id) {
    unrequested_programs_.erase(id);
    checkpoint_programs_.erase(id);
    const u32 name = nameOf(program_names_, id);
    if (!name) return;
    if (auto it = pending_programs_.find(id); it != pending_programs_.end()) {
        glDeleteShader(it->second.vertex);
        glDeleteShader(it->second.fragment);
        pending_programs_.erase(it);
    }
    glDeleteProgram(name);
    if (current_program_name_ == name) current_program_name_ = 0;
    setName(program_names_, id, 0);
}

void GLDevice::backendUseProgram(u32 id) {
    const u32 name = programName(id);
    if (name == current_program_name_) return;
    checkpoint_program_bound_ = !checkpoint_programs_.empty() && checkpoint_programs_.count(id) != 0;
    glUseProgram(name);
    current_program_name_ = name;
}

i32 GLDevice::backendUniformLocation(u32 program, const char* name) {
    const u32 glName = programName(program);
    return glName ? glGetUniformLocation(glName, name) : -1;
}

i32 GLDevice::backendAttribLocation(u32 program, const char* name) {
    const u32 glName = programName(program);
    return glName ? glGetAttribLocation(glName, name) : -1;
}

void GLDevice::backendSetUniform(i32 location, const GfxUniformValue& value) {
    if (location < 0) return;
    switch (value.type) {
    case GfxUniformValue::Type::Int:   glUniform1i(location, value.i); break;
    case GfxUniformValue::Type::Float: glUniform1f(location, value.f[0]); break;
    case GfxUniformValue::Type::Vec2:  glUniform2f(location, value.f[0], value.f[1]); break;
    case GfxUniformValue::Type::Vec3:  glUniform3f(location, value.f[0], value.f[1], value.f[2]); break;
    case GfxUniformValue::Type::Vec4:
        glUniform4f(location, value.f[0], value.f[1], value.f[2], value.f[3]);
        break;
    case GfxUniformValue::Type::Mat3:  glUniformMatrix3fv(location, 1, GL_FALSE, value.f); break;
    case GfxUniformValue::Type::Mat4:  glUniformMatrix4fv(location, 1, GL_FALSE, value.f); break;
    case GfxUniformValue::Type::None:  break;
    }
}

namespace {

GfxUniformType fromGLUniformType(GLenum type) {
    switch (type) {
    case GL_FLOAT:        return GfxUniformType::Float;
    case GL_FLOAT_VEC2:   return GfxUniformType::Vec2;
    case GL_FLOAT_VEC3:   return GfxUniformType::Vec3;
    case GL_FLOAT_VEC4:   return GfxUniformType::Vec4;
    case GL_INT:          return GfxUniformType::Int;
    case GL_INT_VEC2:     return GfxUniformType::IVec2;
    case GL_INT_VEC3:     return GfxUniformType::IVec3;
    case GL_INT_VEC4:     return GfxUniformType::IVec4;
    case GL_BOOL:         return GfxUniformType::Bool;
    case GL_FLOAT_MAT2:   return GfxUniformType::Mat2;
    case GL_FLOAT_MAT3:   return GfxUniformType::Mat3;
    case GL_FLOAT_MAT4:   return GfxUniformType::Mat4;
    case GL_SAMPLER_2D:   return GfxUniformType::Sampler2D;
    case GL_SAMPLER_CUBE: return GfxUniformType::SamplerCube;
    case GL_SAMPLER_2D_ARRAY: return GfxUniformType::Sampler2DArray;
    case GL_SAMPLER_3D:   return GfxUniformType::Sampler3D;
    case GL_SAMPLER_2D_SHADOW: return GfxUniformType::Sampler2DShadow;
    case GL_SAMPLER_CUBE_SHADOW: return GfxUniformType::SamplerCubeShadow;
    case GL_SAMPLER_2D_ARRAY_SHADOW: return GfxUniformType::Sampler2DArrayShadow;
    case GL_INT_SAMPLER_2D: case GL_INT_SAMPLER_3D: case GL_INT_SAMPLER_CUBE: case GL_INT_SAMPLER_2D_ARRAY:
    case GL_UNSIGNED_INT_SAMPLER_2D: case GL_UNSIGNED_INT_SAMPLER_3D: case GL_UNSIGNED_INT_SAMPLER_CUBE:
    case GL_UNSIGNED_INT_SAMPLER_2D_ARRAY:
        return GfxUniformType::IntSampler;
    default:              return GfxUniformType::Unknown;
    }
}

}  // namespace

std::vector<GfxUniformInfo> GLDevice::backendActiveUniforms(u32 program) {
    std::vector<GfxUniformInfo> result;
    const GLuint programId = programName(program);
    if (!programId) return result;

    GLint count = 0;
    glGetProgramiv(programId, GL_ACTIVE_UNIFORMS, &count);
    if (count <= 0) return result;

    GLint maxNameLen = 0;
    glGetProgramiv(programId, GL_ACTIVE_UNIFORM_MAX_LENGTH, &maxNameLen);
    if (maxNameLen <= 0) maxNameLen = 64;

    std::string nameBuf(static_cast<size_t>(maxNameLen), '\0');
    result.reserve(static_cast<size_t>(count));

    for (GLint i = 0; i < count; ++i) {
        GLsizei nameLen = 0;
        GLint size = 0;
        GLenum type = 0;
        glGetActiveUniform(programId, static_cast<GLuint>(i),
                           static_cast<GLsizei>(maxNameLen), &nameLen,
                           &size, &type, nameBuf.data());

        std::string name(nameBuf.data(), static_cast<size_t>(nameLen));
        if (name == gfx::kLoopFloorUniform) continue;
        const auto bracket = name.find('[');
        if (bracket != std::string::npos) {
            name.erase(bracket);
        }

        GfxUniformInfo info;
        info.name = std::move(name);
        info.type = fromGLUniformType(type);
        info.location = glGetUniformLocation(programId, info.name.c_str());
        info.arraySize = size > 0 ? static_cast<u32>(size) : 1u;
        result.push_back(std::move(info));
    }

    return result;
}

u32 GLDevice::backendUniformBlockIndex(u32 program, const char* name) {
    const u32 glName = programName(program);
    if (!glName) return GFX_INVALID_UNIFORM_BLOCK;
    return static_cast<u32>(glGetUniformBlockIndex(glName, name));
}

void GLDevice::backendUniformBlockBinding(u32 program, u32 nativeBlockIndex, u32 bindingPoint) {
    const u32 glName = programName(program);
    if (glName) glUniformBlockBinding(glName, nativeBlockIndex, bindingPoint);
}

// =============================================================================
// Buffer Operations
// =============================================================================

void GLDevice::uploadBufferStore(u32 id, u32 offsetBytes, const void* data, u32 sizeBytes, bool respec) {
    const u32 name = nameOf(buffer_names_, id);
    const BufferDesc* desc = bufferDesc(BufferHandle{id});
    if (!name || !desc) return;

    // GL_ELEMENT_ARRAY_BUFFER binding is VAO state: uploading through it while some
    // VAO is bound would silently rewire that VAO's index buffer. Detach first.
    if (desc->usage == GfxBufferUsage::Index) {
        glBindVertexArray(0);
        bound_vao_ = 0;
    }

    const GLenum target = toGLBufferTarget(desc->usage);
    glBindBuffer(target, name);
    if (respec) {
        glBufferData(target, sizeBytes, data, desc->dynamic ? GL_DYNAMIC_DRAW : GL_STATIC_DRAW);
    } else {
        glBufferSubData(target, offsetBytes, sizeBytes, data);
    }
}

bool GLDevice::backendCreateBuffer(u32 id, const BufferDesc& desc, const void* data) {
    GLuint name = 0;
    glGenBuffers(1, &name);
    if (!name) return false;
    setName(buffer_names_, id, name);
    uploadBufferStore(id, 0, data, desc.size, /*respec=*/true);
    // A slot keeps naming the buffer across a rebuild; the context it was bound in does not.
    for (usize slot = 0; slot < uniform_slots_.size(); ++slot) {
        if (uniform_slots_[slot] == id) bindUniformSlot(static_cast<u32>(slot), name);
    }
    return true;
}

void GLDevice::backendDeleteBuffer(u32 id) {
    GLuint name = nameOf(buffer_names_, id);
    if (!name) return;
    // The VAOs that read this buffer go with it: GL gives a deleted name to the next buffer made, and a VAO still keyed by it would be taken for that one.
    releaseVaosUsing(name);
    glDeleteBuffers(1, &name);
    setName(buffer_names_, id, 0);
    // The context unbinds a deleted buffer from the slots that held it; the record of those slots must not go on saying it is there.
    for (UniformBound& bound : uniform_bound_) {
        if (bound.known && bound.name == name) bound = {};
    }
}

void GLDevice::backendUpdateBuffer(u32 id, u32 offsetBytes, const void* data, u32 sizeBytes) {
    uploadBufferStore(id, offsetBytes, data, sizeBytes, /*respec=*/false);
}

void GLDevice::backendResizeBuffer(u32 id, const BufferDesc& desc, const void* data) {
    uploadBufferStore(id, 0, data, desc.size, /*respec=*/true);
}

void GLDevice::backendSetUniformBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes, u32 sizeBytes) {
    setName(uniform_slots_, slot, static_cast<u32>(buffer));
    if (slot >= uniform_ranges_.size()) uniform_ranges_.resize(static_cast<usize>(slot) + 1);
    uniform_ranges_[slot] = {offsetBytes, sizeBytes};
    bindUniformSlot(slot, nameOf(buffer_names_, static_cast<u32>(buffer)));
}

void GLDevice::bindUniformSlot(u32 slot, u32 name) {
    const UniformRange range = slot < uniform_ranges_.size() ? uniform_ranges_[slot] : UniformRange{};
    // Most binds of a frame are to what the slot holds already: the same frame constants and the same material block, once per draw.
    if (slot >= uniform_bound_.size()) uniform_bound_.resize(static_cast<usize>(slot) + 1);
    UniformBound& held = uniform_bound_[slot];
    const u32 wantSize = name ? range.size : 0;
    const u32 wantOffset = (name && range.size) ? range.offset : 0;
    if (held.known && held.name == name && held.offset == wantOffset && held.size == wantSize) return;
    held = {name, wantOffset, wantSize, true};
    submissions().bind();
    if (name && range.size) {
        glBindBufferRange(GL_UNIFORM_BUFFER, slot, name, range.offset, range.size);
    } else {
        glBindBufferBase(GL_UNIFORM_BUFFER, slot, name);
    }
}

// =============================================================================
// Vertex Input
// =============================================================================

void GLDevice::backendDeleteVertexLayout(u32 id) {
    for (auto it = vaos_.begin(); it != vaos_.end();) {
        if (it->first.layout != id) {
            ++it;
            continue;
        }
        if (it->second.vao != 0) {
            if (bound_vao_ == it->second.vao) {
                glBindVertexArray(0);
                bound_vao_ = 0;
            }
            glDeleteVertexArrays(1, &it->second.vao);
        }
        last_vao_ = nullptr;
        it = vaos_.erase(it);
    }
}

void GLDevice::releaseVaosUsing(u32 bufferName) {
    if (!bufferName) return;
    for (auto it = vaos_.begin(); it != vaos_.end();) {
        bool reads = it->first.ibo == bufferName;
        for (u32 slot = 0; slot < MAX_VERTEX_BUFFER_SLOTS; ++slot) reads = reads || it->first.vbo[slot] == bufferName;
        if (!reads) {
            ++it;
            continue;
        }
        if (it->second.vao != 0) {
            if (bound_vao_ == it->second.vao) {
                glBindVertexArray(0);
                bound_vao_ = 0;
            }
            glDeleteVertexArrays(1, &it->second.vao);
        }
        last_vao_ = nullptr;
        it = vaos_.erase(it);
    }
}

void GLDevice::setVertexBuffer(u32 slot, BufferHandle buffer, u32 offsetBytes) {
    if (slot >= MAX_VERTEX_BUFFER_SLOTS) return;
    pending_vbo_[slot] = nameOf(buffer_names_, static_cast<u32>(buffer));
    pending_vbo_offset_[slot] = offsetBytes;
}

void GLDevice::setIndexBuffer(BufferHandle buffer) {
    pending_ibo_ = nameOf(buffer_names_, static_cast<u32>(buffer));
}

void GLDevice::prepareVertexState() {
    const auto* layout = vertexLayoutRecord(VertexLayoutHandle{current_layout_});
    if (!layout) return;
    const VertexLayoutDesc& desc = layout->desc;
    const u32 slots = layout->bufferSlots;
    VaoKey key;
    key.layout = current_layout_;
    key.ibo = pending_ibo_;
    for (u32 slot = 0; slot < MAX_VERTEX_BUFFER_SLOTS; ++slot) {
        if (slots & (1u << slot)) key.vbo[slot] = pending_vbo_[slot];
    }
    if (!last_vao_ || !(key == last_vao_key_)) {
        last_vao_ = &vaos_[key];
        last_vao_key_ = key;
    }
    VaoCache& rec = *last_vao_;

    if (rec.vao == 0) {
        glGenVertexArrays(1, &rec.vao);
        rec.configured = false;
    }
    if (bound_vao_ != rec.vao) {
        glBindVertexArray(rec.vao);
        submissions().bind();
        bound_vao_ = rec.vao;
    }

    if (!rec.configured || rec.bakedIbo != pending_ibo_) {
        glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, pending_ibo_);
        submissions().bind();
        rec.bakedIbo = pending_ibo_;
    }

    for (u32 slot = 0; slot < MAX_VERTEX_BUFFER_SLOTS; ++slot) {
        if (!(slots & (1u << slot))) continue;
        if (rec.configured && rec.bakedVbo[slot] == pending_vbo_[slot]
            && rec.bakedOffset[slot] == pending_vbo_offset_[slot]) {
            continue;
        }

        glBindBuffer(GL_ARRAY_BUFFER, pending_vbo_[slot]);
        submissions().bind();
        for (u32 a = 0; a < desc.attributeCount; ++a) {
            const GfxVertexAttribute& attr = desc.attributes[a];
            if (attr.bufferSlot != slot) continue;
            glEnableVertexAttribArray(attr.location);
            const void* at = reinterpret_cast<const void*>(
                static_cast<uintptr_t>(pending_vbo_offset_[slot] + attr.offset));
            // An un-normalized integer attribute reaches the shader AS an
            // integer, through a different entry point: the float one converts,
            // and a converted joint index is not an index.
            if (!attr.normalized && isIntegerAttribute(attr.type)) {
                glVertexAttribIPointer(
                    attr.location, attr.components, toGLDataType(attr.type),
                    static_cast<GLsizei>(desc.strides[slot]), at);
            } else {
                glVertexAttribPointer(
                    attr.location, attr.components, toGLDataType(attr.type),
                    attr.normalized ? GL_TRUE : GL_FALSE,
                    static_cast<GLsizei>(desc.strides[slot]), at);
            }
            glVertexAttribDivisor(attr.location, desc.instanceStep[slot] ? 1 : 0);
        }
        rec.bakedVbo[slot] = pending_vbo_[slot];
        rec.bakedOffset[slot] = pending_vbo_offset_[slot];
    }
    rec.configured = true;
}

// =============================================================================
// Pipeline State
// =============================================================================

void GLDevice::applyStencilMode(GfxStencilMode mode) {
    // Mirrors the former StateTracker stencil sequences. The reference value is applied
    // separately by setStencilReference (it is dynamic, not pipeline state).
    switch (mode) {
    case GfxStencilMode::Off:
        setStencilTest(false);
        setStencilMask(0xFF);
        setColorMask(true, true, true, true);
        break;
    case GfxStencilMode::Write:
        setStencilTest(true);
        setStencilOp(GfxStencilOp::Keep, GfxStencilOp::Keep, GfxStencilOp::Replace);
        setColorMask(false, false, false, false);
        setStencilMask(0xFF);
        break;
    case GfxStencilMode::Increment:
    case GfxStencilMode::Decrement:
    case GfxStencilMode::Zero:
        setStencilTest(true);
        setStencilOp(GfxStencilOp::Keep, GfxStencilOp::Keep,
            mode == GfxStencilMode::Increment ? GfxStencilOp::Incr
                : mode == GfxStencilMode::Decrement ? GfxStencilOp::Decr : GfxStencilOp::Zero);
        setColorMask(false, false, false, false);
        setStencilMask(0xFF);
        break;
    case GfxStencilMode::Test:
    case GfxStencilMode::TestOutside:
        setStencilTest(true);
        setStencilOp(GfxStencilOp::Keep, GfxStencilOp::Keep, GfxStencilOp::Keep);
        setColorMask(true, true, true, true);
        setStencilMask(0x00);
        break;
    }
}

void GLDevice::backendSetPipeline(u32 id, const PipelineDesc& desc) {
    if (id == current_pipeline_id_) return;
    backendUseProgram(static_cast<u32>(desc.program));
    setBlendEnabled(desc.blendEnabled);
    setBlendMode(desc.blend, desc.layerAlpha);
    setDepthTest(desc.depthTest);
    setDepthWrite(desc.depthWrite);
    setCulling(desc.cullEnabled);
    if (desc.cullEnabled) setCullFace(desc.cullFront);
    setDepthBias(desc.depthBias, static_cast<i32>(desc.depthPrepass) - static_cast<i32>(desc.surfaceOverlay));
    applyStencilMode(desc.stencil);
    // After the stencil mode, which states the colour mask for its own sake: a depth-only draw takes it away whatever the stencil said.
    if (!desc.colorWrite) setColorMask(false, false, false, false);
    // The surface pass's draw keeps the colour attachment bound and masks it where the device can (see es_gl_mask_first); everything else
    // gives the first buffer its mask back, as the mask is the context's, not the target's.
    const bool maskFirst = desc.surfaceOverlay && current_fbo_has_gbuffer_ && indexed_blend_ == 1;
    applyFirstMask(maskFirst);
    // Less everywhere but the surface pass's draw, which lands on the depth its colour draw just wrote.
    const i8 depthFunc = desc.surfaceOverlay ? 1 : 0;
    if (!depth_func_set_ || depth_func_ != depthFunc) {
        glDepthFunc(desc.surfaceOverlay ? GL_LEQUAL : GL_LESS);
        depth_func_set_ = true;
        depth_func_ = depthFunc;
    }
    // Without the indexed mask the surface pass's draw leaves the colour slot NONE, and its coverage would come from the record's alpha:
    // it draws without alpha-to-coverage there.
    const bool coverage = desc.alphaToCoverage && !(desc.surfaceOverlay && !maskFirst);
    if (static_cast<i8>(coverage) != alpha_to_coverage_) {
        if (coverage) glEnable(GL_SAMPLE_ALPHA_TO_COVERAGE);
        else glDisable(GL_SAMPLE_ALPHA_TO_COVERAGE);
        alpha_to_coverage_ = static_cast<i8>(coverage);
    }

    if (current_checkpoint_ && current_checkpoint_->recording) {
        prepareCheckpointDraw(desc.colorWrite && color_mask_ != 0 && !maskFirst && !desc.surfaceOverlay);
    }
    if (current_fbo_has_gbuffer_ || current_checkpoint_) {
        applyDrawBuffers(desc.gbuffer && current_fbo_has_gbuffer_, desc.albedo, desc.surfaceOverlay && !maskFirst);
    }
    applySurfaceBlend(desc.blendEnabled && desc.gbuffer && current_fbo_has_gbuffer_);

    current_pipeline_id_ = id;
    current_topology_ = desc.topology;
    current_stencil_mode_ = desc.stencil;
    current_layout_ = static_cast<u32>(desc.vertexLayout);
}

/** @brief Set depth bias, constant plus slope-scaled. */
void GLDevice::setDepthBias(i16 bias, i32 extraUnits) {
    const i32 units = static_cast<i32>(bias) + extraUnits;
    if (bias == current_depth_bias_ && units == current_depth_bias_units_) return;
    if (bias == 0 && units == 0) {
        glDisable(GL_POLYGON_OFFSET_FILL);
    } else {
        glEnable(GL_POLYGON_OFFSET_FILL);
        glPolygonOffset(static_cast<f32>(bias), static_cast<f32>(units));
    }
    current_depth_bias_ = bias;
    current_depth_bias_units_ = units;
}

void GLDevice::setStencilReference(i32 ref) {
    switch (current_stencil_mode_) {
    case GfxStencilMode::Write:
        setStencilFunc(GfxStencilFunc::Always, ref, 0xFF);
        break;
    case GfxStencilMode::Test:
        setStencilFunc(GfxStencilFunc::Equal, ref, 0xFF);
        break;
    case GfxStencilMode::Increment:
    case GfxStencilMode::Decrement:
    case GfxStencilMode::Zero:
        setStencilFunc(GfxStencilFunc::Equal, ref, 0xFF);
        break;
    case GfxStencilMode::TestOutside:
        setStencilFunc(GfxStencilFunc::NotEqual, ref, 0xFF);
        break;
    case GfxStencilMode::Off:
        break;
    }
}

void GLDevice::backendInvalidatePipelineCache() {
    current_pipeline_id_ = 0;
    current_stencil_mode_ = GfxStencilMode::Off;
    stencil_test_state_.reset();
    stencil_ops_.reset();
    current_program_name_ = 0;
    current_blend_ = static_cast<BlendMode>(0xFF);
}

// =============================================================================
// Draw Calls
// =============================================================================

/** The mode the bound pipeline's topology means. */
u32 GLDevice::primitiveMode() const {
    return current_topology_ == GfxTopology::Lines ? GL_LINES : GL_TRIANGLES;
}

void GLDevice::drawElements(u32 indexCount, GfxDataType indexType, u32 byteOffset) {
    if (!isDeviceUsable()) return;
    prepareVertexState();
    countDraw(cap_state_[kCapDepthTest] != 0);
    glDrawElements(primitiveMode(), static_cast<GLsizei>(indexCount), toGLDataType(indexType),
                   reinterpret_cast<const void*>(static_cast<uintptr_t>(byteOffset)));
}

void GLDevice::drawArrays(u32 first, u32 vertexCount) {
    if (!isDeviceUsable()) return;
    prepareVertexState();
    countDraw(cap_state_[kCapDepthTest] != 0);
    glDrawArrays(primitiveMode(), static_cast<GLint>(first), static_cast<GLsizei>(vertexCount));
}

void GLDevice::drawElementsInstancedMulti(GfxDataType indexType, const u32* counts, const u32* byteOffsets,
                                          const u32* instanceCounts, u32 drawCount) {
#ifdef __EMSCRIPTEN__
    if (!multi_draw_) {
        GfxDevice::drawElementsInstancedMulti(indexType, counts, byteOffsets, instanceCounts, drawCount);
        return;
    }
    if (!isDeviceUsable() || drawCount == 0) return;
    prepareVertexState();
    multi_counts_.resize(drawCount);
    multi_instances_.resize(drawCount);
    multi_offsets_.resize(drawCount);
    for (u32 k = 0; k < drawCount; ++k) {
        multi_counts_[k] = static_cast<i32>(counts[k]);
        multi_instances_[k] = static_cast<i32>(instanceCounts[k]);
        multi_offsets_[k] = reinterpret_cast<const void*>(static_cast<uintptr_t>(byteOffsets[k]));
        // Counted as the draws they are: a draw count that halved because they shared a call would read as work saved on the GPU.
        countDraw(cap_state_[kCapDepthTest] != 0);
    }
    glMultiDrawElementsInstancedWEBGL(primitiveMode(), multi_counts_.data(), toGLDataType(indexType), multi_offsets_.data(),
                                      multi_instances_.data(), static_cast<GLsizei>(drawCount));
#else
    GfxDevice::drawElementsInstancedMulti(indexType, counts, byteOffsets, instanceCounts, drawCount);
#endif
}

void GLDevice::drawElementsInstanced(u32 indexCount, GfxDataType indexType, u32 byteOffset, u32 instanceCount) {
    if (!isDeviceUsable()) return;
    prepareVertexState();
    countDraw(cap_state_[kCapDepthTest] != 0);
    glDrawElementsInstanced(primitiveMode(), static_cast<GLsizei>(indexCount), toGLDataType(indexType),
                            reinterpret_cast<const void*>(static_cast<uintptr_t>(byteOffset)),
                            static_cast<GLsizei>(instanceCount));
}

// =============================================================================
// Textures
// =============================================================================

u32 GLDevice::textureTarget(u32 name) const {
    if (!array_names_.empty() && array_names_.count(name)) return GL_TEXTURE_2D_ARRAY;
    if (!volume_names_.empty() && volume_names_.count(name)) return GL_TEXTURE_3D;
    return GL_TEXTURE_2D;
}

// A unit holds a 2D, an array and a 3D binding side by side; the sampler type of the program decides which is read.
// =============================================================================
// Vertex feedback
// =============================================================================

namespace {
// What a feedback program rasterizes is discarded, but a program still links with a fragment stage.
constexpr const char* kFeedbackFragment = "#version 300 es\nprecision mediump float;\nout vec4 o;\nvoid main() { o = vec4(0.0); }\n";
}  // namespace

u32 GLDevice::createFeedbackProgram(const char* vertexSrc, const char* const* varyings, u32 varyingCount,
                                    const char* const* blocks, u32 blockCount, std::string* outLog) {
    if (!vertexSrc || varyingCount == 0 || blockCount > GfxFeedbackRun::kMaxBlocks) {
        if (outLog) *outLog = "a feedback program needs a vertex stage and something to capture";
        return 0;
    }
    FeedbackProgram program;
    program.vertex = vertexSrc;
    for (u32 i = 0; i < varyingCount; ++i) program.varyings.emplace_back(varyings[i]);
    for (u32 i = 0; i < blockCount; ++i) program.blocks.emplace_back(blocks[i]);
    if (isDeviceUsable() && !linkFeedback(program, outLog)) return 0;
    const u32 id = next_feedback_id_++;
    feedback_programs_.emplace(id, std::move(program));
    return id;
}

bool GLDevice::linkFeedback(FeedbackProgram& program, std::string* outLog) {
    const char* vertexSrc = program.vertex.c_str();
    const GLuint vertex = glCreateShader(GL_VERTEX_SHADER);
    glShaderSource(vertex, 1, &vertexSrc, nullptr);
    glCompileShader(vertex);
    GLint ok = 0;
    glGetShaderiv(vertex, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        const std::string log = readShaderInfoLog(vertex);
        if (outLog) *outLog = log;
        ES_LOG_ERROR("Feedback vertex stage did not compile: {}", log);
        glDeleteShader(vertex);
        program.failed = true;
        return false;
    }
    const GLuint fragment = glCreateShader(GL_FRAGMENT_SHADER);
    glShaderSource(fragment, 1, &kFeedbackFragment, nullptr);
    glCompileShader(fragment);
    const GLuint name = glCreateProgram();
    glAttachShader(name, vertex);
    glAttachShader(name, fragment);
    std::vector<const char*> captured;
    for (const std::string& v : program.varyings) captured.push_back(v.c_str());
    glTransformFeedbackVaryings(name, static_cast<GLsizei>(captured.size()), captured.data(), GL_INTERLEAVED_ATTRIBS);
    glLinkProgram(name);
    glDeleteShader(vertex);
    glDeleteShader(fragment);
    glGetProgramiv(name, GL_LINK_STATUS, &ok);
    if (!ok) {
        const std::string log = readProgramInfoLog(name);
        if (outLog) *outLog = log;
        ES_LOG_ERROR("Feedback program did not link: {}", log);
        glDeleteProgram(name);
        program.failed = true;
        return false;
    }
    for (u32 i = 0; i < program.blocks.size(); ++i) {
        const GLuint index = glGetUniformBlockIndex(name, program.blocks[i].c_str());
        if (index != GL_INVALID_INDEX) glUniformBlockBinding(name, index, i);
    }
    program.name = name;
    program.failed = false;
    return true;
}

void GLDevice::deleteFeedbackProgram(u32 program) {
    const auto it = feedback_programs_.find(program);
    if (it == feedback_programs_.end()) return;
    if (it->second.name) {
        if (current_program_name_ == it->second.name) current_program_name_ = 0;
        glDeleteProgram(it->second.name);
    }
    feedback_programs_.erase(it);
}

bool GLDevice::runFeedback(const GfxFeedbackRun& run) {
    if (!isDeviceUsable() || run.count == 0 || run.inputVec4s == 0 || run.input == run.output) return false;
    const auto it = feedback_programs_.find(run.program);
    if (it == feedback_programs_.end() || it->second.failed) return false;
    FeedbackProgram& program = it->second;
    if (!program.name && !linkFeedback(program, nullptr)) return false;
    const u32 input = nameOf(buffer_names_, static_cast<u32>(run.input));
    const u32 output = nameOf(buffer_names_, static_cast<u32>(run.output));
    if (!input || !output) return false;
    for (u32 b = 0; b < run.blockCount; ++b) {
        if (!nameOf(buffer_names_, static_cast<u32>(run.blocks[b].buffer))) return false;
    }

    // The state the draws keep track of is left as they know it, or forgotten where it is not: the program, the
    // vertex array, the generic array binding and the uniform slots this run borrows.
    glUseProgram(program.name);
    current_program_name_ = program.name;
    current_pipeline_id_ = 0;
    if (!feedback_vao_) glGenVertexArrays(1, &feedback_vao_);
    glBindVertexArray(feedback_vao_);
    bound_vao_ = feedback_vao_;
    glBindBuffer(GL_ARRAY_BUFFER, input);
    for (u32 a = 0; a < run.inputVec4s; ++a) {
        glEnableVertexAttribArray(a);
        glVertexAttribPointer(a, 4, GL_FLOAT, GL_FALSE, static_cast<GLsizei>(run.inputStride),
                              reinterpret_cast<const void*>(static_cast<uintptr_t>(a * 16u)));
        glVertexAttribDivisor(a, 0);
    }
    // The array is this device's own: what an earlier run with more inputs left on is all there is to turn off.
    for (u32 a = run.inputVec4s; a < 8u; ++a) glDisableVertexAttribArray(a);
    // A buffer bound for feedback may be bound nowhere else while it is written (WebGL refuses the draw).
    glBindBuffer(GL_ARRAY_BUFFER, 0);
    for (u32 b = 0; b < run.blockCount; ++b) {
        const GfxFeedbackRun::Block& block = run.blocks[b];
        const u32 name = nameOf(buffer_names_, static_cast<u32>(block.buffer));
        if (block.size) glBindBufferRange(GL_UNIFORM_BUFFER, b, name, static_cast<GLintptr>(block.offset), static_cast<GLsizeiptr>(block.size));
        else glBindBufferBase(GL_UNIFORM_BUFFER, b, name);
    }
    if (!feedback_object_) glGenTransformFeedbacks(1, &feedback_object_);
    glBindTransformFeedback(GL_TRANSFORM_FEEDBACK, feedback_object_);
    if (run.outputBytes) glBindBufferRange(GL_TRANSFORM_FEEDBACK_BUFFER, 0, output, static_cast<GLintptr>(run.outputOffset), static_cast<GLsizeiptr>(run.outputBytes));
    else glBindBufferBase(GL_TRANSFORM_FEEDBACK_BUFFER, 0, output);
    glEnable(GL_RASTERIZER_DISCARD);
    glBeginTransformFeedback(GL_POINTS);
    glDrawArrays(GL_POINTS, 0, static_cast<GLsizei>(run.count));
    glEndTransformFeedback();
    glDisable(GL_RASTERIZER_DISCARD);
    glBindBufferBase(GL_TRANSFORM_FEEDBACK_BUFFER, 0, 0);
    glBindBuffer(GL_TRANSFORM_FEEDBACK_BUFFER, 0);
    glBindTransformFeedback(GL_TRANSFORM_FEEDBACK, 0);
    glBindVertexArray(0);
    bound_vao_ = 0;

    // The slots go back to what the renderer last set them to.
    for (u32 b = 0; b < run.blockCount; ++b) {
        if (b < uniform_bound_.size()) uniform_bound_[b].known = false;
        bindUniformSlot(b, b < uniform_slots_.size() ? nameOf(buffer_names_, uniform_slots_[b]) : 0u);
    }
    return true;
}

void GLDevice::bindTexture(u32 slot, TextureHandle texture) {
    const u32 name = nameOf(texture_names_, static_cast<u32>(texture));
    if (slot >= kTextureSlots) {  // beyond the cache — bind directly
        glActiveTexture(GL_TEXTURE0 + slot);
        glBindTexture(textureTarget(name), name);
        submissions().bind();
        return;
    }
    if (bound_texture_[slot] == name) return;  // already bound to this sampler unit
    if (active_texture_unit_ != slot) {
        glActiveTexture(GL_TEXTURE0 + slot);
        active_texture_unit_ = slot;
    }
    glBindTexture(textureTarget(name), name);
    bound_texture_[slot] = name;
    submissions().bind();
}

void GLDevice::bindTextureForEdit(u32 name) {
    glBindTexture(textureTarget(name), name);
    if (active_texture_unit_ < kTextureSlots) bound_texture_[active_texture_unit_] = name;
}

void GLDevice::evictSamplerBinding(u32 name) {
    if (name == 0) return;
    for (u32 slot = 0; slot < kTextureSlots; ++slot) {
        if (bound_texture_[slot] != name) continue;
        if (active_texture_unit_ != slot) {
            glActiveTexture(GL_TEXTURE0 + slot);
            active_texture_unit_ = slot;
        }
        glBindTexture(textureTarget(name), 0);
        bound_texture_[slot] = 0;
    }
}

bool GLDevice::backendCreateTexture(u32 id, const TextureDesc& desc, const void* pixels) {
    // Multisampled: a renderbuffer, never sampled, only drawn into and resolved
    // from. It takes no filter or wrap because nothing reads it through a sampler.
    if (desc.samples > 1) {
        GLuint rb = 0;
        glGenRenderbuffers(1, &rb);
        glBindRenderbuffer(GL_RENDERBUFFER, rb);
        auto glfmt = toGLPixelFormat(desc.format);
        glRenderbufferStorageMultisample(GL_RENDERBUFFER, static_cast<GLsizei>(desc.samples),
                                         glfmt.internalFormat,
                                         static_cast<GLsizei>(desc.width),
                                         static_cast<GLsizei>(desc.height));
        glBindRenderbuffer(GL_RENDERBUFFER, 0);
        if (rb == 0) return false;
        setName(texture_names_, id, rb);
        return true;
    }

    GLuint name = 0;
    glGenTextures(1, &name);
    if (name == 0) return false;
    setName(texture_names_, id, name);

    auto gl = toGLPixelFormat(desc.format);
    if (desc.volume) {
        // As an array's: the slices go up in the rows given, and nothing is mipmapped.
        volume_names_.insert(name);
        bindTextureForEdit(name);
        const TightRowScope rows(desc.format, desc.width);
        glTexImage3D(GL_TEXTURE_3D, 0, static_cast<GLint>(gl.internalFormat),
                     static_cast<GLsizei>(desc.width), static_cast<GLsizei>(desc.height),
                     static_cast<GLsizei>(std::max(1u, desc.layers)), 0, gl.format, gl.type, pixels);
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_MIN_FILTER, toGLFilter(desc.minFilter));
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_MAG_FILTER, toGLFilter(desc.magFilter));
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_S, toGLWrap(desc.wrapS));
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_T, toGLWrap(desc.wrapT));
        glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_R, toGLWrap(desc.wrapT));
        return true;
    }
    if (desc.isArray()) {
        // WebGL2 refuses UNPACK_FLIP_Y for a 3D upload, so the layers go up in the rows given.
        array_names_.insert(name);
        bindTextureForEdit(name);
        const TightRowScope rows(desc.format, desc.width);
        glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, static_cast<GLint>(gl.internalFormat),
                     static_cast<GLsizei>(desc.width), static_cast<GLsizei>(desc.height),
                     static_cast<GLsizei>(desc.layers), 0, gl.format, gl.type, pixels);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, toGLMinFilter(desc));
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, toGLFilter(desc.magFilter));
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_S, toGLWrap(desc.wrapS));
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_T, toGLWrap(desc.wrapT));
        setAnisotropy(desc, desc.mipmaps, GL_TEXTURE_2D_ARRAY);
        if (desc.mipmaps && pixels) glGenerateMipmap(GL_TEXTURE_2D_ARRAY);
        return true;
    }
    bindTextureForEdit(name);
    {
        const TightRowScope rows(desc.format, desc.width);
        const FlippedRows upload(desc.flipY, pixels, desc.format, desc.width, desc.height, upload_scratch_);
        glTexImage2D(GL_TEXTURE_2D, 0, static_cast<GLint>(gl.internalFormat),
                     static_cast<GLsizei>(desc.width), static_cast<GLsizei>(desc.height),
                     0, gl.format, gl.type, upload.pixels());
    }

    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, toGLMinFilter(desc));
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, toGLFilter(desc.magFilter));
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, toGLWrap(desc.wrapS));
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, toGLWrap(desc.wrapT));
    setAnisotropy(desc, desc.mipmaps);

    if (desc.mipmaps && pixels && !uploadOddMipChain(desc, pixels, desc.flipY, upload_scratch_)) {
        glGenerateMipmap(GL_TEXTURE_2D);
    }
    return true;
}

bool GLDevice::backendCreateCompressedTexture(u32 id, const TextureDesc& desc, GfxCompressedFormat format,
                                              const void* data, u32 byteLength, u32 mipLevels) {
    GLuint name = 0;
    glGenTextures(1, &name);
    if (name == 0) return false;
    setName(texture_names_, id, name);
    bindTextureForEdit(name);

    // Upload each mip level from the concatenated, block-aligned pyramid.
    const u32 levels = mipLevels ? mipLevels : 1;
    const GfxBlockInfo bi = gfxCompressedBlockInfo(format);
    const GLenum glFmt = toGLCompressedFormat(format);
    const u8* ptr = static_cast<const u8*>(data);
    const u8* end = ptr + byteLength;
    for (u32 level = 0; level < levels; ++level) {
        const u32 lw = (desc.width >> level) ? (desc.width >> level) : 1u;
        const u32 lh = (desc.height >> level) ? (desc.height >> level) : 1u;
        const u32 blocksX = (lw + bi.blockWidth - 1) / bi.blockWidth;
        const u32 blocksY = (lh + bi.blockHeight - 1) / bi.blockHeight;
        const u32 levelBytes = blocksX * blocksY * bi.bytesPerBlock;
        if (levelBytes > static_cast<usize>(end - ptr)) break;   // truncated pyramid
        glCompressedTexImage2D(GL_TEXTURE_2D, static_cast<GLint>(level), glFmt,
                               static_cast<GLsizei>(lw), static_cast<GLsizei>(lh),
                               0, static_cast<GLsizei>(levelBytes), ptr);
        ptr += levelBytes;
    }

    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, static_cast<GLint>(levels - 1));
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER,
                    levels > 1 ? GL_LINEAR_MIPMAP_LINEAR : toGLFilter(desc.minFilter));
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, toGLFilter(desc.magFilter));
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, toGLWrap(desc.wrapS));
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, toGLWrap(desc.wrapT));
    setAnisotropy(desc, levels > 1);
    return true;
}

bool GLDevice::backendAdoptTexture(u32 id, u32 nativeId, TextureDesc& desc) {
    if (nativeId == 0) return false;
    // Imported WebGL textures already have their sampler applied by the uploader.
    // Record it once here so readers use the same state as the device.
    // Left bound and cached: a GL query names a texture made in JS as 0, so restoring from one unbinds it under the cache.
    bindTextureForEdit(nativeId);
    auto readWrap = [](GLenum axis) {
        GLint value = GL_REPEAT;
        glGetTexParameteriv(GL_TEXTURE_2D, axis, &value);
        if (value == GL_MIRRORED_REPEAT) return TextureWrap::MirroredRepeat;
        if (value == GL_CLAMP_TO_EDGE) return TextureWrap::ClampToEdge;
        return TextureWrap::Repeat;
    };
    desc.wrapS = readWrap(GL_TEXTURE_WRAP_S);
    desc.wrapT = readWrap(GL_TEXTURE_WRAP_T);
    // The uploader made a mip chain where it set a mip min-filter. Recorded, a write rebuilds the chain and a sampler
    // change keeps sampling it; unrecorded, a write reached level 0 alone and what is drawn from afar kept the old texels.
    GLint min = GL_LINEAR, mag = GL_LINEAR;
    glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, &min);
    glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, &mag);
    desc.mipmaps = min != GL_NEAREST && min != GL_LINEAR;
    desc.minFilter = min == GL_NEAREST || min == GL_NEAREST_MIPMAP_NEAREST || min == GL_NEAREST_MIPMAP_LINEAR
        ? TextureFilter::Nearest : TextureFilter::Linear;
    desc.magFilter = mag == GL_NEAREST ? TextureFilter::Nearest : TextureFilter::Linear;
    setName(texture_names_, id, nativeId);
    return true;
}

void GLDevice::backendDeleteTexture(u32 id) {
    GLuint name = nameOf(texture_names_, id);
    if (!name) return;
    if (isRenderbuffer(id)) {
        glDeleteRenderbuffers(1, &name);
    } else {
        evictSamplerBinding(name);
        glDeleteTextures(1, &name);
        array_names_.erase(name);
        volume_names_.erase(name);
    }
    setName(texture_names_, id, 0);
}

void GLDevice::backendMoveTexture(u32 into, u32 from) {
    setName(texture_names_, into, nameOf(texture_names_, from));
    setName(texture_names_, from, 0);
}

bool GLDevice::backendUpdateTexture(u32 id, i32 x, i32 y, u32 width, u32 height,
                                    const void* pixels, bool flipY) {
    const TextureDesc* desc = textureDesc(TextureHandle{id});
    const GfxPixelFormat fmt = desc ? desc->format : GfxPixelFormat::RGBA8;
    auto gl = toGLPixelFormat(fmt);
    const auto name = nameOf(texture_names_, id);
    if (!name || isRenderbuffer(id)) return false;
    bindTextureForEdit(name);
    const TightRowScope rows(fmt, width);
    const FlippedRows upload(flipY, pixels, fmt, width, height, upload_scratch_);
    glTexSubImage2D(GL_TEXTURE_2D, 0, x, y,
                    static_cast<GLsizei>(width), static_cast<GLsizei>(height),
                    gl.format, gl.type, upload.pixels());
    return true;
}

void GLDevice::backendSetTextureParams(u32 id, const TextureDesc& desc) {
    const u32 name = nameOf(texture_names_, id);
    const GLenum target = textureTarget(name);
    bindTextureForEdit(name);
    glTexParameteri(target, GL_TEXTURE_MIN_FILTER, toGLMinFilter(desc));
    glTexParameteri(target, GL_TEXTURE_MAG_FILTER, toGLFilter(desc.magFilter));
    glTexParameteri(target, GL_TEXTURE_WRAP_S, toGLWrap(desc.wrapS));
    glTexParameteri(target, GL_TEXTURE_WRAP_T, toGLWrap(desc.wrapT));
    setAnisotropy(desc, desc.mipmaps, target);
}

void GLDevice::backendGenerateMipmaps(u32 id, const void* pixels, bool flipY) {
    const u32 name = nameOf(texture_names_, id);
    const GLenum target = textureTarget(name);
    bindTextureForEdit(name);
    const TextureDesc* desc = textureDesc(TextureHandle{id});
    if (!desc || !uploadOddMipChain(*desc, pixels, flipY, upload_scratch_)) glGenerateMipmap(target);
    if (desc) {
        glTexParameteri(target, GL_TEXTURE_MIN_FILTER, toGLMinFilter(*desc));
    }
}

// =============================================================================
// Framebuffer
// =============================================================================

bool GLDevice::boundFramebufferComplete(std::initializer_list<TextureHandle> attachments) {
    std::string make;
    u32 width = 0, height = 0;
    bool sized = true;
    for (const TextureHandle texture : attachments) {
        const TextureDesc* d = texture != TextureHandle::Invalid ? textureDesc(texture) : nullptr;
        if (!d) {
            make += '-';
            continue;
        }
        if (width == 0) { width = d->width; height = d->height; }
        sized = sized && d->width == width && d->height == height;
        make += static_cast<char>('A' + static_cast<int>(d->format));
        make += isRenderbuffer(static_cast<u32>(texture)) ? 'r' : 't';
        make += std::to_string(d->samples);
        make += ',';
    }
    make += sized ? '=' : '~';
    if (const auto it = framebuffer_complete_.find(make); it != framebuffer_complete_.end()) return it->second;
    const bool complete = glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
    framebuffer_complete_.emplace(std::move(make), complete);
    return complete;
}

bool GLDevice::backendCreateFramebuffer(u32 id, const FramebufferDesc& desc) {
    GLuint fbo = 0;
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);

    auto attach = [&](GLenum point, TextureHandle texture) {
        const u32 textureId = static_cast<u32>(texture);
        const u32 name = nameOf(texture_names_, textureId);
        const TextureDesc* td = textureDesc(texture);
        if (isRenderbuffer(textureId)) {
            glFramebufferRenderbuffer(GL_FRAMEBUFFER, point, GL_RENDERBUFFER, name);
        } else if (td && td->isArray()) {
            // One layer of an array: only the first colour attachment names one (FramebufferDesc::color0Layer).
            glFramebufferTextureLayer(GL_FRAMEBUFFER, point, name, 0, static_cast<GLint>(point == GL_COLOR_ATTACHMENT0 ? desc.color0Layer : 0));
        } else {
            glFramebufferTexture2D(GL_FRAMEBUFFER, point, GL_TEXTURE_2D, name, 0);
        }
    };
    auto depthPoint = [&](TextureHandle texture) {
        const TextureDesc* d = textureDesc(texture);
        return d && d->format == GfxPixelFormat::DepthComponent24 ? GL_DEPTH_ATTACHMENT
                                                                  : GL_DEPTH_STENCIL_ATTACHMENT;
    };

    if (desc.color0 != TextureHandle::Invalid) attach(GL_COLOR_ATTACHMENT0, desc.color0);
    if (desc.color1 != TextureHandle::Invalid) attach(GL_COLOR_ATTACHMENT1, desc.color1);
    if (desc.color2 != TextureHandle::Invalid) attach(GL_COLOR_ATTACHMENT2, desc.color2);
    if (desc.depthStencil != TextureHandle::Invalid) {
        // Attach point follows the texture's pixel format (depth-only vs packed depth+stencil).
        attach(depthPoint(desc.depthStencil), desc.depthStencil);
    }

    const bool complete = boundFramebufferComplete({desc.color0, desc.color1, desc.color2, desc.depthStencil});
    glBindFramebuffer(GL_FRAMEBUFFER, screen_name_);
    if (!complete) {
        glDeleteFramebuffers(1, &fbo);
        return false;
    }
    setName(framebuffer_names_, id, fbo);

    // A multisampled target keeps a second, single-sample framebuffer of its own
    // to resolve into. It is the target's, not a pass's: whoever leaves the
    // target gets the resolve for free and never has to ask for it.
    if (desc.resolveColor0 != TextureHandle::Invalid) {
        GLuint dst = 0;
        glGenFramebuffers(1, &dst);
        glBindFramebuffer(GL_FRAMEBUFFER, dst);
        attach(GL_COLOR_ATTACHMENT0, desc.resolveColor0);
        if (desc.resolveColor1 != TextureHandle::Invalid) attach(GL_COLOR_ATTACHMENT1, desc.resolveColor1);
        if (desc.resolveColor2 != TextureHandle::Invalid) attach(GL_COLOR_ATTACHMENT2, desc.resolveColor2);
        if (desc.resolveDepthStencil != TextureHandle::Invalid) {
            attach(depthPoint(desc.resolveDepthStencil), desc.resolveDepthStencil);
        }
        const bool ok = boundFramebufferComplete({desc.resolveColor0, desc.resolveColor1, desc.resolveColor2, desc.resolveDepthStencil});
        glBindFramebuffer(GL_FRAMEBUFFER, screen_name_);
        if (ok) {
            framebuffer_resolve_[id] = {dst, desc.width, desc.height,
                                        desc.resolveDepthStencil != TextureHandle::Invalid,
                                        desc.resolveColor1 != TextureHandle::Invalid,
                                        desc.resolveColor2 != TextureHandle::Invalid};
        } else {
            glDeleteFramebuffers(1, &dst);
            ES_LOG_ERROR("GLDevice: multisample resolve target incomplete");
        }
    }
    return true;
}

/**
 * Blits a multisampled target into the single-sample one it owns. Depth rides
 * along because a post-process effect reads the scene's depth and a
 * multisampled depth attachment cannot be sampled — GL_NEAREST is the only
 * filter a depth blit accepts.
 */
void GLDevice::resolveFramebuffer(u32 framebufferId) {
    auto it = framebuffer_resolve_.find(framebufferId);
    if (it == framebuffer_resolve_.end() || it->second.destFbo == 0) return;
    const auto& r = it->second;
    if (r.width == 0 || r.height == 0) return;
    submissions().pass();
    glBindFramebuffer(GL_READ_FRAMEBUFFER, fbName(framebufferId));
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, r.destFbo);
    const GLsizei w = static_cast<GLsizei>(r.width), h = static_cast<GLsizei>(r.height);
    if (r.gbuffer) {
        // Each attachment on its own: a blit copies the read buffer into every live draw buffer,
        // and the two are different surfaces.
        const GLsizei count = r.albedo ? 3 : 2;
        const GLenum only0[3] = {GL_COLOR_ATTACHMENT0, GL_NONE, GL_NONE};
        const GLenum only1[3] = {GL_NONE, GL_COLOR_ATTACHMENT1, GL_NONE};
        const GLenum only2[3] = {GL_NONE, GL_NONE, GL_COLOR_ATTACHMENT2};
        glDrawBuffers(count, only0);
        glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_LINEAR);
        glReadBuffer(GL_COLOR_ATTACHMENT1);
        glDrawBuffers(count, only1);
        // Nearest: a normal or a roughness averaged with its neighbour's is neither's.
        glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_NEAREST);
        if (r.albedo) {
            glReadBuffer(GL_COLOR_ATTACHMENT2);
            glDrawBuffers(count, only2);
            glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_NEAREST);
        }
        glReadBuffer(GL_COLOR_ATTACHMENT0);
    } else {
        glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_LINEAR);
    }
    if (r.depth) {
        // A separate blit: depth and colour cannot share one when the filter
        // differs, and depth refuses anything but NEAREST.
        glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_DEPTH_BUFFER_BIT, GL_NEAREST);
    }
    if (pass_discard_msaa_) {
        // Resolved, and nothing draws on it again: a tile-based GPU need not write the samples out to memory.
        GLenum attachments[5];
        GLsizei n = 0;
        attachments[n++] = GL_COLOR_ATTACHMENT0;
        if (r.gbuffer) attachments[n++] = GL_COLOR_ATTACHMENT1;
        if (r.albedo) attachments[n++] = GL_COLOR_ATTACHMENT2;
        attachments[n++] = GL_DEPTH_ATTACHMENT;
        attachments[n++] = GL_STENCIL_ATTACHMENT;
        glInvalidateFramebuffer(GL_READ_FRAMEBUFFER, n, attachments);
    }
    glBindFramebuffer(GL_FRAMEBUFFER, fbName(current_framebuffer_));
}

void GLDevice::discardLeftDepth() {
    if (!pass_discard_depth_ || current_framebuffer_ == 0) return;
    const GLenum depth = GL_DEPTH_ATTACHMENT;
    glBindFramebuffer(GL_FRAMEBUFFER, fbName(current_framebuffer_));
    glInvalidateFramebuffer(GL_FRAMEBUFFER, 1, &depth);
}

bool GLDevice::framePending() {
    if (!frame_fence_) return false;
    if (!isDeviceUsable()) { frame_fence_ = nullptr; return false; }
    // A timeout of 0 asks without waiting (WebGL allows no other); the answer moves on between tasks.
    const GLenum state = glClientWaitSync(static_cast<GLsync>(frame_fence_), 0, 0);
    if (state == GL_TIMEOUT_EXPIRED) return true;
    glDeleteSync(static_cast<GLsync>(frame_fence_));
    frame_fence_ = nullptr;
    return false;
}

void GLDevice::endFrame() {
    // Fenced first, before anything below may return: the frame's work is all submitted, whatever framebuffer is bound.
    if (isDeviceUsable()) {
        if (frame_fence_) glDeleteSync(static_cast<GLsync>(frame_fence_));
        frame_fence_ = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
        // The fence only passes once the GPU has been handed what is before it.
        glFlush();
        submissions().submitted();
    }
    // The default framebuffer's depth and stencil are never read after the frame, which the page shows by its colour: a tile-based GPU that is told so
    // does not write them out. Only with that framebuffer bound, so nothing is rebound under whoever draws next.
    if (current_framebuffer_ != 0) return;
    // A framebuffer the platform owns is not the default one: GL_DEPTH names nothing on it, and its depth is the platform's to keep or not.
    if (screen_name_ != 0) return;
    if (default_depth_bits_ < 0) {
        GLint depth = 0, stencil = 0;
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        glGetIntegerv(GL_DEPTH_BITS, &depth);
        glGetIntegerv(GL_STENCIL_BITS, &stencil);
        default_depth_bits_ = depth > 0 ? 1 : 0;
        default_stencil_bits_ = stencil > 0 ? 1 : 0;
    }
    GLenum attachments[2];
    GLsizei n = 0;
    if (default_depth_bits_ > 0) attachments[n++] = GL_DEPTH;
    if (default_stencil_bits_ > 0) attachments[n++] = GL_STENCIL;
    if (n == 0) return;
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glInvalidateFramebuffer(GL_FRAMEBUFFER, n, attachments);
}

void GLDevice::backendDeleteFramebuffer(u32 id) {
    if (auto it = color_checkpoints_.find(id); it != color_checkpoints_.end()) {
        if (current_checkpoint_ == &it->second) current_checkpoint_ = nullptr;
        deleteTexture(it->second.color);
        color_checkpoints_.erase(it);
    }
    if (auto it = framebuffer_resolve_.find(id); it != framebuffer_resolve_.end()) {
        if (it->second.destFbo != 0) glDeleteFramebuffers(1, &it->second.destFbo);
        framebuffer_resolve_.erase(it);
    }
    GLuint name = nameOf(framebuffer_names_, id);
    if (name != 0) glDeleteFramebuffers(1, &name);
    setName(framebuffer_names_, id, 0);
}

void GLDevice::beginColorCheckpoint(FramebufferHandle target, const f32 clear[4]) {
    if (!color_checkpoints_supported_ || !isDeviceUsable() ||
        static_cast<u32>(target) != current_framebuffer_) return;
    const auto* fb = framebufferDesc(target);
    const auto* original = fb ? textureDesc(fb->color0) : nullptr;
    if (!original || original->samples <= 1 || fb->depthStencil == TextureHandle::Invalid) return;
    auto& checkpoint = color_checkpoints_[current_framebuffer_];
    if (checkpoint.color == TextureHandle::Invalid) {
        const TextureDesc desc = *original;
        checkpoint.color = createTexture(desc, GfxContent::transient(), nullptr);
        if (checkpoint.color == TextureHandle::Invalid) return;
    }
    const u32 name = nameOf(texture_names_, static_cast<u32>(checkpoint.color));
    if (!name) return;

    const GLenum names[] = {GL_COLOR_ATTACHMENT0, GL_NONE, GL_NONE, GL_COLOR_ATTACHMENT3};
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT3, GL_RENDERBUFFER, name);
    if (!checkpoint.validated) {
        if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
            glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT3, GL_RENDERBUFFER, 0);
            deleteTexture(checkpoint.color);
            current_checkpoint_ = nullptr;
            color_checkpoints_.erase(current_framebuffer_);
            return;
        }
        checkpoint.validated = true;
    }
    checkpoint.attached = checkpoint.recording = checkpoint.complete = true;
    current_checkpoint_ = &checkpoint;
    glDrawBuffers(4, names);
    glClearBufferfv(GL_COLOR, 3, clear);
    draw_buffers_ = -1;
    current_pipeline_id_ = 0;
}

void GLDevice::prepareCheckpointDraw(bool writesColor) {
    if (writesColor && !checkpoint_program_bound_) current_checkpoint_->complete = false;
}

bool GLDevice::colorCheckpointComplete(FramebufferHandle target) const {
    const auto it = color_checkpoints_.find(static_cast<u32>(target));
    return it != color_checkpoints_.end() && it->second.recording && it->second.complete;
}

bool GLDevice::programWritesColorCheckpoint(ShaderHandle program) const {
    return checkpoint_programs_.contains(static_cast<u32>(program));
}

void GLDevice::sealColorCheckpoint(FramebufferHandle target) {
    if (auto it = color_checkpoints_.find(static_cast<u32>(target)); it != color_checkpoints_.end()) {
        it->second.recording = false;
        if (current_checkpoint_ == &it->second) {
            draw_buffers_ = -1;
            current_pipeline_id_ = 0;
        }
    }
}

bool GLDevice::restoreColorCheckpoint(FramebufferHandle target) {
    if (!isDeviceUsable() || !current_checkpoint_ || !current_checkpoint_->complete ||
        current_checkpoint_->recording || current_checkpoint_->swapped ||
        static_cast<u32>(target) != current_framebuffer_) return false;
    // The intervening draws can all be skipped while their shaders warm. In
    // that case the framebuffer still has its mirrored draw buffers selected.
    applyDrawBuffers(false, false);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT3, GL_RENDERBUFFER, 0);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER,
                              nameOf(texture_names_, static_cast<u32>(current_checkpoint_->color)));
    current_checkpoint_->swapped = true;
    return true;
}

void GLDevice::endColorCheckpoint(FramebufferHandle target) {
    const u32 id = static_cast<u32>(target);
    const auto it = color_checkpoints_.find(id);
    if (it == color_checkpoints_.end()) return;
    auto& checkpoint = it->second;
    if (isDeviceUsable() && checkpoint.attached) {
        glBindFramebuffer(GL_FRAMEBUFFER, fbName(id));
        const GLenum primary = GL_COLOR_ATTACHMENT0;
        glDrawBuffers(1, &primary);
        glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT3, GL_RENDERBUFFER, 0);
        if (checkpoint.swapped) {
            const auto* fb = framebufferDesc(target);
            glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER,
                                      nameOf(texture_names_, static_cast<u32>(fb->color0)));
        }
        glBindFramebuffer(GL_FRAMEBUFFER, fbName(current_framebuffer_));
    }
    checkpoint.attached = checkpoint.recording = checkpoint.complete = checkpoint.swapped = false;
}

void GLDevice::clearStencil(i32 value) {
    setClearStencil(value);
    clear(false, false, true);
}

void GLDevice::beginRenderPass(const RenderPassDesc& desc) {
    const u32 target = static_cast<u32>(desc.target);
    if (presenter_ && target == 0) screen_pending_present_ = true;
    // Retargeting LEAVES the previous target, and the model has no explicit pass
    // object to hang the resolve on — so leaving is the event, whether it comes
    // from endRenderPass or from being retargeted out from under.
    if (current_framebuffer_ != target) {
        resolveFramebuffer(current_framebuffer_);
        discardLeftDepth();
    }
    pass_discard_msaa_ = desc.discardMultisampled;
    pass_discard_depth_ = desc.discardDepth;
    current_framebuffer_ = target;
    submissions().pass();
    glBindFramebuffer(GL_FRAMEBUFFER, fbName(target));

    // A target's own attachment must not stay bound to a sampler while it is drawn
    // into: GL leaves that undefined and some drivers raise a feedback-loop error
    // (a minimap composited last frame and drawn into this one).
    if (const FramebufferDesc* fb = framebufferDesc(desc.target)) {
        evictSamplerBinding(nameOf(texture_names_, static_cast<u32>(fb->color0)));
        evictSamplerBinding(nameOf(texture_names_, static_cast<u32>(fb->depthStencil)));
        if (fb->color1 != TextureHandle::Invalid) {
            evictSamplerBinding(nameOf(texture_names_, static_cast<u32>(fb->color1)));
        }
        if (fb->color2 != TextureHandle::Invalid) {
            evictSamplerBinding(nameOf(texture_names_, static_cast<u32>(fb->color2)));
        }
    }
    // Which draw buffers are live is the framebuffer's own state and a pipeline decides it per draw,
    // so a pass starts by saying it is not yet known — and the pipeline cache forgets, or a pipeline
    // left bound by the last pass would skip the call that says it.
    const FramebufferDesc* passTarget = framebufferDesc(desc.target);
    const bool hasGBuffer = passTarget && passTarget->color1 != TextureHandle::Invalid;
    const auto checkpoint = color_checkpoints_.find(target);
    const bool wasCheckpoint = current_checkpoint_ != nullptr;
    current_checkpoint_ = checkpoint != color_checkpoints_.end() ? &checkpoint->second : nullptr;
    if (hasGBuffer || current_fbo_has_gbuffer_ || current_checkpoint_ || wasCheckpoint) {
        current_pipeline_id_ = 0;
        draw_buffers_ = -1;
    }
    current_fbo_has_gbuffer_ = hasGBuffer;
    current_fbo_has_albedo_ = hasGBuffer && passTarget->color2 != TextureHandle::Invalid;

    if (!desc.clearColor && !desc.clearDepth && !desc.clearStencil) return;

    // Load-op values ride the pass — no sticky device clear state to drift.
    if (desc.clearColor) {
        setClearColor(desc.clearColorValue[0], desc.clearColorValue[1],
                      desc.clearColorValue[2], desc.clearColorValue[3]);
    }
    if (desc.clearStencil) setClearStencil(desc.clearStencilValue);

    // Load-op clears set their own scissor or disable it, never inheriting the last draw's.
    const bool scoped = desc.clearW != 0;
    if (scoped) {
        setScissorTest(true);
        setScissor(desc.clearX, desc.clearY,
                   static_cast<i32>(desc.clearW), static_cast<i32>(desc.clearH));
    } else {
        setScissorTest(false);
    }
    // The first attachment takes the clear colour (the camera's background); the second records what a
    // surface is, and the background is not one, so it clears to zero — "nothing wrote here".
    applyFirstMask(false);
    if (hasGBuffer && desc.clearColor) applyDrawBuffers(false, false);
    clear(desc.clearColor, desc.clearDepth, desc.clearStencil);
    if (hasGBuffer && desc.clearColor) {
        applyDrawBuffers(true, current_fbo_has_albedo_);
        const GLfloat zero[4] = {0.0f, 0.0f, 0.0f, 0.0f};
        glClearBufferfv(GL_COLOR, 1, zero);
        if (current_fbo_has_albedo_) glClearBufferfv(GL_COLOR, 2, zero);
    }
    if (scoped) setScissorTest(false);
}

void GLDevice::applyFirstMask(bool masked) {
    if (masked == first_masked_) return;
#ifdef __EMSCRIPTEN__
    es_gl_mask_first(masked ? 1 : 0, color_mask_ < 0 ? 15 : color_mask_);
#endif
    first_masked_ = masked;
}

void GLDevice::applySurfaceBlend(bool off) {
    if (off == surface_blend_off_ || indexed_blend_ != 1) return;
#ifdef __EMSCRIPTEN__
    es_gl_surface_blend(off ? 1 : 0);
#endif
    surface_blend_off_ = off;
}

void GLDevice::applyDrawBuffers(bool gbuffer, bool albedo, bool surfaceOnly) {
    const i8 written = !gbuffer ? 0 : (albedo && current_fbo_has_albedo_) ? 2 : 1;
    const bool mirror = current_checkpoint_ && current_checkpoint_->recording && current_checkpoint_->complete &&
                        checkpoint_program_bound_ && !surfaceOnly;
    const i8 mode = static_cast<i8>(written + (surfaceOnly && gbuffer ? 2 : 0));
    const i8 want = static_cast<i8>(mode + (mirror ? 5 : 0));
    if (draw_buffers_ == want) return;
    // A slot is NONE for a draw that does not write it, so a shader with fewer outputs does not leave an
    // undefined value in the surface record or the albedo. The surface pass's draw writes the record and not the colour.
    const GLenum sets[5][3] = {
        {GL_COLOR_ATTACHMENT0, GL_NONE, GL_NONE},
        {GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_NONE},
        {GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2},
        {GL_NONE, GL_COLOR_ATTACHMENT1, GL_NONE},
        {GL_NONE, GL_COLOR_ATTACHMENT1, GL_COLOR_ATTACHMENT2},
    };
    const auto* primary = sets[mode];
    if (mirror) {
        const GLenum both[] = {primary[0], primary[1], primary[2], GL_COLOR_ATTACHMENT3};
        glDrawBuffers(4, both);
    } else {
        const GLsizei count = current_fbo_has_albedo_ ? 3 : current_fbo_has_gbuffer_ ? 2 : 1;
        glDrawBuffers(count, primary);
    }
    draw_buffers_ = want;
}

void GLDevice::endRenderPass() {
    resolveFramebuffer(current_framebuffer_);
    discardLeftDepth();
    pass_discard_msaa_ = false;
    pass_discard_depth_ = false;
    current_framebuffer_ = 0;
    current_fbo_has_gbuffer_ = false;
    current_fbo_has_albedo_ = false;
    current_checkpoint_ = nullptr;
    glBindFramebuffer(GL_FRAMEBUFFER, screen_name_);
}

u32 GLDevice::maxSamples() {
    if (max_samples_ != 0) return max_samples_;
    GLint n = 0;
    glGetIntegerv(GL_MAX_SAMPLES, &n);
    max_samples_ = n > 1 ? static_cast<u32>(n) : 1u;
    return max_samples_;
}

// =============================================================================
// Readback (async seam; GL resolves at request time)
// =============================================================================

bool GLDevice::setScreenTarget(u32 nativeName) {
    if (screen_name_ == nativeName) return true;
    screen_name_ = nativeName;
    // Bound now when the screen is what is drawn to: the next draw lands where the frame is shown.
    if (current_framebuffer_ == 0) glBindFramebuffer(GL_FRAMEBUFFER, screen_name_);
    return true;
}

ReadbackHandle GLDevice::captureNextFrame(u32 w, u32 h) {
    if (!isDeviceUsable()) return ReadbackHandle::Invalid;
    if (w == 0 || h == 0) return ReadbackHandle::Invalid;
    Readback readback;
    readback.size = static_cast<usize>(w) * h * 4;
    if (presenter_) {
        // The host swaps this device's frames (present()), and what a window surface holds after a swap is undefined: the
        // frame is read at its next present, after it is drawn and before it is shown. Pending until then.
        if (pending_capture_ != 0) return ReadbackHandle::Invalid;
        const u32 id = next_readback_id_++;
        readbacks_[id] = std::move(readback);
        pending_capture_ = id;
        pending_capture_w_ = w;
        pending_capture_h_ = h;
        return static_cast<ReadbackHandle>(id);
    }
    readback.pixels.resize(readback.size);
    glBindFramebuffer(GL_FRAMEBUFFER, screen_name_);
    auto gl = toGLPixelFormat(GfxPixelFormat::RGBA8);
    glReadPixels(0, 0, static_cast<GLsizei>(w), static_cast<GLsizei>(h), gl.format, gl.type, readback.pixels.data());
    submissions().submitted();
    const u32 id = next_readback_id_++;
    readbacks_[id] = std::move(readback);
    return static_cast<ReadbackHandle>(id);
}

void GLDevice::setPresenter(std::function<bool()> swap) {
    presenter_ = std::move(swap);
    screen_pending_present_ = false;
}

void GLDevice::present() {
    present_work_ms_ = 0.0f;
    if (!presenter_ || !isDeviceUsable()) return;
    // A window's backbuffer is undefined after a swap. Keep the front image until a screen pass replaces it.
    if (!screen_pending_present_) {
        if (pending_capture_ != 0) discardReadback(static_cast<ReadbackHandle>(pending_capture_));
        return;
    }
    screen_pending_present_ = false;
    if (pending_capture_ != 0) {
        const auto it = readbacks_.find(pending_capture_);
        if (it != readbacks_.end()) {
            glBindFramebuffer(GL_FRAMEBUFFER, screen_name_);
            readIntoBuffer(it->second, pending_capture_w_, pending_capture_h_);
            if (current_framebuffer_ != 0) glBindFramebuffer(GL_FRAMEBUFFER, fbName(current_framebuffer_));
        }
        pending_capture_ = 0;
    }
    // The swap is where a GLES driver does most of the frame's work on this thread (it flushes and builds the GPU's
    // commands there), so its CPU time is the part of the frame the loop's own clock does not see: see presentWorkMs.
    const f64 before = threadCpuMs();
    const bool shown = presenter_();
    const f64 after = threadCpuMs();
    present_work_ms_ = before >= 0.0 && after >= before ? static_cast<f32>(after - before) : 0.0f;
    if (!shown) {
        markDeviceLost(GfxDeviceLostReason::ContextLost, "the window surface refused the frame (eglSwapBuffers)", "present");
    }
}

ReadbackHandle GLDevice::requestReadback(FramebufferHandle target, u32 w, u32 h) {
    if (!isDeviceUsable()) return ReadbackHandle::Invalid;
    if (w == 0 || h == 0) return ReadbackHandle::Invalid;
    Readback readback;
    readback.size = static_cast<usize>(w) * h * 4;
    // Called outside a pass (framebuffer 0 bound); bind the source, read, restore.
    glBindFramebuffer(GL_FRAMEBUFFER, fbName(static_cast<u32>(target)));
    readIntoBuffer(readback, w, h);
    glBindFramebuffer(GL_FRAMEBUFFER, screen_name_);
    const u32 id = next_readback_id_++;
    readbacks_[id] = std::move(readback);
    return static_cast<ReadbackHandle>(id);
}

ReadbackHandle GLDevice::requestBufferReadback(BufferHandle buffer, u32 offsetBytes, u32 sizeBytes) {
    if (!isDeviceUsable() || sizeBytes == 0) return ReadbackHandle::Invalid;
    const GLuint source = nameOf(buffer_names_, static_cast<u32>(buffer));
    if (source == 0) return ReadbackHandle::Invalid;
    // Copied on the GPU into a buffer of its own behind a fence, and read from there by takeReadback as a framebuffer's pixels are:
    // what the GPU wrote (a particle step's state) leaves without anything waiting for it.
    Readback readback;
    readback.size = sizeBytes;
    GLuint copy = 0;
    glGenBuffers(1, &copy);
    glBindBuffer(GL_COPY_WRITE_BUFFER, copy);
    glBufferData(GL_COPY_WRITE_BUFFER, static_cast<GLsizeiptr>(sizeBytes), nullptr, GL_STREAM_READ);
    glBindBuffer(GL_COPY_READ_BUFFER, source);
    glCopyBufferSubData(GL_COPY_READ_BUFFER, GL_COPY_WRITE_BUFFER, static_cast<GLintptr>(offsetBytes), 0,
                        static_cast<GLsizeiptr>(sizeBytes));
    glBindBuffer(GL_COPY_READ_BUFFER, 0);
    glBindBuffer(GL_COPY_WRITE_BUFFER, 0);
    readback.buffer = copy;
    readback.fence = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
    glFlush();
    submissions().submitted();
    const u32 id = next_readback_id_++;
    readbacks_[id] = std::move(readback);
    return static_cast<ReadbackHandle>(id);
}

void GLDevice::readIntoBuffer(Readback& readback, u32 w, u32 h) {
    // Into a buffer, in the GPU's own time: nothing here waits for the frame to be drawn. GLES 3 has pixel-pack buffers
    // and fences wherever WebGL2 does, so a phone reads the same way a browser does, not by stalling on glReadPixels.
    const auto gl = toGLPixelFormat(GfxPixelFormat::RGBA8);
    GLuint buffer = 0;
    glGenBuffers(1, &buffer);
    glBindBuffer(GL_PIXEL_PACK_BUFFER, buffer);
    glBufferData(GL_PIXEL_PACK_BUFFER, static_cast<GLsizeiptr>(readback.size), nullptr, GL_STREAM_READ);
    glReadPixels(0, 0, static_cast<GLsizei>(w), static_cast<GLsizei>(h), gl.format, gl.type, nullptr);
    glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
    readback.buffer = buffer;
    readback.fence = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
    // The fence only passes once the GPU has been handed what is before it.
    glFlush();
    submissions().submitted();
}

bool GLDevice::copyFramebufferColor(FramebufferHandle source, TextureHandle dst) {
    if (!isDeviceUsable()) return false;
    const TextureDesc* desc = textureDesc(dst);
    const u32 name = nameOf(texture_names_, static_cast<u32>(dst));
    if (!desc || name == 0 || desc->samples > 1 || desc->layered()) return false;
    glBindFramebuffer(GL_READ_FRAMEBUFFER, fbName(static_cast<u32>(source)));
    bindTextureForEdit(name);
    submissions().pass();
    glCopyTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 0, 0, static_cast<GLsizei>(desc->width), static_cast<GLsizei>(desc->height));
    glBindFramebuffer(GL_READ_FRAMEBUFFER, 0);
    return true;
}

GfxReadbackStatus GLDevice::pollReadback(ReadbackHandle handle) {
    auto it = readbacks_.find(static_cast<u32>(handle));
    if (it == readbacks_.end()) return GfxReadbackStatus::Failed;
    Readback& readback = it->second;
    // Booked for the next present and not read yet (captureNextFrame).
    if (static_cast<u32>(handle) == pending_capture_) return GfxReadbackStatus::Pending;
    if (!readback.fence) return readback.buffer || !readback.pixels.empty() ? GfxReadbackStatus::Ready : GfxReadbackStatus::Failed;
    if (!isDeviceUsable()) return GfxReadbackStatus::Failed;
    // A timeout of 0 asks without waiting (WebGL allows no other); the answer moves on between tasks, so a caller polls across them.
    const GLenum state = glClientWaitSync(static_cast<GLsync>(readback.fence), 0, 0);
    if (state == GL_WAIT_FAILED) return GfxReadbackStatus::Failed;
    if (state != GL_ALREADY_SIGNALED && state != GL_CONDITION_SATISFIED) return GfxReadbackStatus::Pending;
    glDeleteSync(static_cast<GLsync>(readback.fence));
    readback.fence = nullptr;
    return GfxReadbackStatus::Ready;
}

bool GLDevice::takeReadback(ReadbackHandle handle, void* dest, usize destSize) {
    auto it = readbacks_.find(static_cast<u32>(handle));
    if (it == readbacks_.end() || destSize < it->second.size) return false;
    // A Pending readback stays alive: only a passed fence lets the bytes be read without waiting for them.
    if (it->second.fence && pollReadback(handle) != GfxReadbackStatus::Ready) return false;
    Readback& readback = it->second;
    if (readback.buffer) {
        glBindBuffer(GL_PIXEL_PACK_BUFFER, readback.buffer);
#ifdef __EMSCRIPTEN__
        glGetBufferSubData(GL_PIXEL_PACK_BUFFER, 0, static_cast<GLsizeiptr>(readback.size), dest);
#else
        // GLES has no glGetBufferSubData; mapping the passed buffer is its way to the bytes, and costs no wait.
        const void* mapped = glMapBufferRange(GL_PIXEL_PACK_BUFFER, 0, static_cast<GLsizeiptr>(readback.size), GL_MAP_READ_BIT);
        if (mapped) {
            std::memcpy(dest, mapped, readback.size);
            glUnmapBuffer(GL_PIXEL_PACK_BUFFER);
        } else {
            glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
            releaseReadback(readback, isDeviceUsable());
            readbacks_.erase(it);
            return false;
        }
#endif
        glBindBuffer(GL_PIXEL_PACK_BUFFER, 0);
    } else {
        std::memcpy(dest, readback.pixels.data(), readback.size);
    }
    releaseReadback(readback, isDeviceUsable());
    readbacks_.erase(it);
    return true;
}

void GLDevice::discardReadback(ReadbackHandle handle) {
    if (static_cast<u32>(handle) == pending_capture_) pending_capture_ = 0;
    auto it = readbacks_.find(static_cast<u32>(handle));
    if (it == readbacks_.end()) return;
    releaseReadback(it->second, isDeviceUsable());
    readbacks_.erase(it);
}

void GLDevice::releaseReadback(Readback& readback, bool live) {
    if (live && readback.fence) glDeleteSync(static_cast<GLsync>(readback.fence));
    if (live && readback.buffer) glDeleteBuffers(1, &readback.buffer);
    readback.fence = nullptr;
    readback.buffer = 0;
}

// =============================================================================
// GPU Timing
// =============================================================================

bool GLDevice::backendCreateTimerQuery(u32 id) {
    if (timer_query_state_ == 0) {
#ifdef __EMSCRIPTEN__
        // Must ENABLE the extension (not just check presence) so emscripten routes the
        // TIME_ELAPSED query entry points.
        EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx = emscripten_webgl_get_current_context();
        timer_query_state_ =
            (ctx && emscripten_webgl_enable_extension(ctx, "EXT_disjoint_timer_query_webgl2")) ? 1 : 2;
#else
        // Not on Android's GLES either: a Mali-G51 (driver r18p0) that offers GL_EXT_disjoint_timer_query drops every
        // frame the query spans, GL_OUT_OF_MEMORY when its work is flushed, so a 3D scene shows black. The frame's time
        // then comes from the frame clock, as on any device without the extension; the Dawn backend still times the GPU.
        timer_query_state_ = 2;
#endif
    }
    if (timer_query_state_ != 1) return false;
    GLuint name = 0;
    glGenQueries(1, &name);
    if (name == 0) return false;
    setName(query_names_, id, name);
    return true;
}

void GLDevice::beginTimerQuery(u32 query) {
    glBeginQuery(GL_TIME_ELAPSED_EXT, nameOf(query_names_, query));
}

void GLDevice::endTimerQuery() {
    glEndQuery(GL_TIME_ELAPSED_EXT);
}

bool GLDevice::timerDisjoint() {
    if (timer_disjoint_pending_) {
        timer_disjoint_pending_ = false;
        return true;
    }
    if (timer_query_state_ != 1) return false;
    GLint disjoint = 0;
    glGetIntegerv(GL_GPU_DISJOINT_EXT, &disjoint);
    return disjoint != 0;
}

bool GLDevice::getTimerQueryNs(u32 query, u64* outNanoseconds) {
    const u32 name = nameOf(query_names_, query);
    if (!name) return false;
    GLuint available = 0;
    glGetQueryObjectuiv(name, GL_QUERY_RESULT_AVAILABLE, &available);
    if (!available) return false;
    GLuint ns = 0;
    glGetQueryObjectuiv(name, GL_QUERY_RESULT, &ns);
    if (outNanoseconds) *outNanoseconds = ns;
    return true;
}

// =============================================================================
// Debug
// =============================================================================

void GLDevice::setWireframe(bool enabled) {
    // glPolygonMode is not available in WebGL2 / GLES3; wireframe is a no-op.
    (void)enabled;
}

u32 GLDevice::getError() {
    const GLenum err = glGetError();
    // GL_CONTEXT_LOST is not an error to handle but the context announcing it is
    // gone; the two enums for it differ by header origin. Reporting it here lets
    // a build with error checking on notice in the same frame.
    if (err == GL_CONTEXT_LOST || err == GL_CONTEXT_LOST_WEBGL) {
        markDeviceLost(GfxDeviceLostReason::ContextLost,
                       "glGetError returned GL_CONTEXT_LOST", "getError");
    }
    return static_cast<u32>(err);
}

std::string GLDevice::getString(GfxStringName name) {
    GLenum e = GL_VERSION;
    switch (name) {
    case GfxStringName::Version:                e = GL_VERSION; break;
    case GfxStringName::Renderer:               e = GL_RENDERER; break;
    case GfxStringName::Vendor:                 e = GL_VENDOR; break;
    case GfxStringName::ShadingLanguageVersion: e = GL_SHADING_LANGUAGE_VERSION; break;
    }
    const char* s = reinterpret_cast<const char*>(glGetString(e));
    return s ? std::string(s) : std::string();
}

i32 GLDevice::getInt(GfxIntParam name) {
    GLenum e = GL_MAX_TEXTURE_SIZE;
    switch (name) {
    case GfxIntParam::MaxTextureSize:       e = GL_MAX_TEXTURE_SIZE; break;
    case GfxIntParam::MaxTextureImageUnits: e = GL_MAX_TEXTURE_IMAGE_UNITS; break;
    case GfxIntParam::MaxVertexAttribs:     e = GL_MAX_VERTEX_ATTRIBS; break;
    }
    GLint v = 0;
    glGetIntegerv(e, &v);
    return static_cast<i32>(v);
}

bool GLDevice::supportsCompressedFormat(GfxCompressedFormat format) {
    switch (format) {
    case GfxCompressedFormat::ETC2_RGB8:
    case GfxCompressedFormat::ETC2_RGBA8:
        return true;  // ETC2/EAC is core in GLES3 / WebGL2 — no extension needed
    case GfxCompressedFormat::ASTC_4x4:
    case GfxCompressedFormat::ASTC_8x8:
        return glExtensionPresent("GL_KHR_texture_compression_astc_ldr")
            || glExtensionPresent("WEBGL_compressed_texture_astc");
    case GfxCompressedFormat::S3TC_DXT1:
    case GfxCompressedFormat::S3TC_DXT5:
        return glExtensionPresent("GL_EXT_texture_compression_s3tc")
            || glExtensionPresent("WEBGL_compressed_texture_s3tc");
    case GfxCompressedFormat::ETC2_RGBA8_SRGB:
        return true;  // sRGB ETC2/EAC is core alongside the UNORM variant
    case GfxCompressedFormat::ASTC_4x4_SRGB:
        return glExtensionPresent("GL_KHR_texture_compression_astc_ldr")
            || glExtensionPresent("WEBGL_compressed_texture_astc");
    case GfxCompressedFormat::S3TC_DXT5_SRGB:
        // Desktop GL ships sRGB DXT via EXT_texture_sRGB; WebGL splits it out.
        return glExtensionPresent("GL_EXT_texture_sRGB")
            || glExtensionPresent("WEBGL_compressed_texture_s3tc_srgb");
    }
    return false;
}

bool GLDevice::supportsFloatTargets() {
    // Asked by the post-process chain several times a frame, and each ask walked the whole extension list across the wasm boundary (a call into the
    // browser for every extension the context has). What a context supports does not change while it lives; init() runs again for a new one.
    if (float_targets_ < 0) {
        // Rendering INTO RGBA16F needs EXT_color_buffer_float on WebGL2 (sampling
        // half-float textures is core; only attachment renderability is gated).
        float_targets_ = (glExtensionPresent("GL_EXT_color_buffer_float") || glExtensionPresent("EXT_color_buffer_float")) ? 1 : 0;
    }
    return float_targets_ == 1;
}

}  // namespace esengine
