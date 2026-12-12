// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ResourceManager.cpp
 * @brief   Central resource management system implementation
 *
 * @author  ESEngine Team
 * @date    2026
 *
 * @copyright Copyright (c) 2026 ESEngine Team
 *            Licensed under the Apache License, Version 2.0.
 */

#include "../core/Half.hpp"
#include "ResourceManager.hpp"
#include "MeshUvDensity.hpp"
#include "MeshEdges.hpp"
#include "ShaderParser.hpp"
#include "../text/BitmapFont.hpp"
#include "../core/Log.hpp"
#include "../core/Revision.hpp"
#include "../renderer/rhi/GfxDevice.hpp"
#include "../renderer/rhi/Shader.hpp"
#include "../renderer/rhi/Texture.hpp"
#include "../renderer/rhi/Buffer.hpp"

#include <algorithm>
#include <cstring>
#include <vector>

namespace esengine::resource {

namespace {

bool meshOwed(const Mesh& mesh, const std::vector<GfxOwedContent>& owed) {
    for (const GfxOwedContent& entry : owed) {
        if (entry.kind == GfxOwedContent::Kind::Buffer
            && (entry.id == static_cast<u32>(mesh.vertexBuffer) || entry.id == static_cast<u32>(mesh.indexBuffer)
                || (mesh.hasEdges() && entry.id == static_cast<u32>(mesh.edgeIndexBuffer)))) {
            return true;
        }
        if (entry.kind == GfxOwedContent::Kind::Texture && entry.id == static_cast<u32>(mesh.morphTexture)) {
            return true;
        }
    }
    return false;
}

}  // namespace

void ResourceManager::init(GfxDevice& device) {
    if (initialized_) {
        ES_LOG_WARN("ResourceManager already initialized");
        return;
    }

    device_ = &device;
    meshArena_.init(device);

    stats_ = {};
    initialized_ = true;
}

void ResourceManager::shutdown() {
    if (!initialized_) {
        return;
    }

    ES_LOG_INFO("ResourceManager shutting down (shaders: {}, textures: {}, vbos: {}, ibos: {}, fonts: {})",
                shaders_.size(), textures_.size(), vertexBuffers_.size(), indexBuffers_.size(), fonts_.size());

    guidToTexture_.clear();
    textureMetadata_.clear();
    ++texture_metadata_revision_;
    fonts_.clear();
    std::vector<ShaderHandle> retiredShaders;
    shaders_.forEachAlive([&](ShaderHandle handle, const Shader&) { retiredShaders.push_back(handle); });
    shaders_.clear();
    if (shaderRetiredCallback_) for (ShaderHandle handle : retiredShaders) shaderRetiredCallback_(shaderRetiredOwner_, handle);
    textures_.clear();
    std::vector<MeshHandle> retiredMeshes;
    meshes_.forEachAlive([&](MeshHandle handle, const Mesh&) { retiredMeshes.push_back(handle); });
    for (MeshHandle handle : retiredMeshes) releaseMesh(handle);
    meshArena_.shutdown();
    vertexBuffers_.clear();
    indexBuffers_.clear();

    // Drop the device ref so a stray create after shutdown returns an empty
    // handle instead of dereferencing a freed GfxDevice (A10).
    device_ = nullptr;
    initialized_ = false;
    ES_LOG_INFO("ResourceManager shutdown complete");
}

void ResourceManager::update() {
    // Hot reload is editor/native-only; no-op on web.
}

// =============================================================================
// Shader Resources
// =============================================================================

GfxShaderLanguage ResourceManager::preferredShaderLanguage() const {
    return (device_ && !device_->supportsShaderLanguage(GfxShaderLanguage::GLSL_ES300))
               ? GfxShaderLanguage::WGSL
               : GfxShaderLanguage::GLSL_ES300;
}

ShaderTargetLanguage ResourceManager::preferredShaderTarget() const {
    return preferredShaderLanguage() == GfxShaderLanguage::WGSL
               ? ShaderTargetLanguage::WGSL
               : ShaderTargetLanguage::GLSL_ES300;
}

bool ResourceManager::deferLinks() const {
    return device_ && device_->skipPendingPrograms();
}

ShaderHandle ResourceManager::createShader(const std::string& vertSrc, const std::string& fragSrc,
                                           bool rewriteLoose, GfxShaderLanguage language, bool deferLink, bool linkOnDemand) {
    if (!device_) return {};

    // Lift loose non-sampler uniforms into a std140 DrawParams block, so this
    // shader's parameters flow through the UBO seam (setUniform writes the CPU
    // shadow; commitParams uploads + binds). ShaderParser-assembled material
    // sources pass rewriteLoose=false: their params already live in
    // MaterialConstants and only sampler uniforms remain loose. The rewriter is
    // a GLSL-source transform — other languages skip it.
    if (rewriteLoose && language == GfxShaderLanguage::GLSL_ES300) {
        DrawParamsRewrite rw = rewriteLooseUniforms(vertSrc, fragSrc);
        if (!rw.layout.empty()) {
            auto shader = Shader::create(*device_, rw.vertexSrc, rw.fragmentSrc);
            if (shader) {
                shader->adoptDrawParams(std::move(rw.layout));
                return shaders_.add(std::move(shader));
            }
            // The unmodified source is the author's ground truth — if the lifted
            // form fails to compile (a rewriter blind spot), fall back to it
            // loudly rather than failing a shader that used to work.
            ES_LOG_WARN("DrawParams rewrite failed to compile; retrying shader with loose uniforms");
        }
    }

    // Through createEx for the LOG: the device already answers why it refused, and a
    // caller that drops it leaves "failed to create" as the only thing anybody sees.
    auto outcome = Shader::createEx(*device_, vertSrc, fragSrc, {}, language, deferLink, linkOnDemand);
    if (!outcome.shader) {
        ES_LOG_ERROR("Failed to create shader from source: {}",
                     outcome.log.empty() ? "no reason given by the device" : outcome.log.c_str());
        return ShaderHandle();
    }
    return shaders_.add(std::move(outcome.shader));
}

ShaderHandle ResourceManager::createShaderWithBindings(const std::string& vertSrc, const std::string& fragSrc,
                                                        std::initializer_list<AttribBinding> bindings,
                                                        GfxShaderLanguage language, bool deferLink) {
    if (!device_) return {};
    auto shader = Shader::createWithBindings(*device_, vertSrc, fragSrc, bindings, language, deferLink);
    if (!shader) {
        ES_LOG_ERROR("Failed to create shader with bindings from source");
        return ShaderHandle();
    }
    return shaders_.add(std::move(shader));
}

ShaderHandle ResourceManager::loadShader(const std::string& vertPath, const std::string& fragPath) {
    // Create cache key from paths
    std::string cacheKey = vertPath + ":" + fragPath;

    // Check cache
    auto cached = shaders_.findByPath(cacheKey);
    if (cached.isValid()) {
        shaders_.addRef(cached);
        stats_.cacheHits++;
        return cached;
    }

    // Load from files
    if (!device_) return {};
    auto shader = Shader::createFromFile(*device_, vertPath, fragPath);
    if (!shader) {
        stats_.cacheMisses++;
        return ShaderHandle();
    }

    stats_.cacheMisses++;
    return shaders_.add(std::move(shader), cacheKey);
}

Shader* ResourceManager::getShader(ShaderHandle handle) {
    return shaders_.get(handle);
}

const Shader* ResourceManager::getShader(ShaderHandle handle) const {
    return shaders_.get(handle);
}

void ResourceManager::releaseShader(ShaderHandle handle) {
    if (handle.isValid()) {
        const bool final = shaders_.getRefCount(handle) == 1;
        shaders_.release(handle.id());
        if (final && shaderRetiredCallback_) shaderRetiredCallback_(shaderRetiredOwner_, handle);
    }
}

u32 ResourceManager::getShaderRefCount(ShaderHandle handle) const {
    return shaders_.getRefCount(handle);
}

// =============================================================================
// Texture Resources
// =============================================================================

GfxContent toGfxContent(ResourceContent content) {
    switch (content) {
    case ResourceContent::Transient: return GfxContent::transient();
    case ResourceContent::Retained:  return GfxContent::retained();
    default:                         return GfxContent::sourced(static_cast<u32>(content), 0);
    }
}

TextureHandle ResourceManager::createTexture(ResourceContent content, const TextureSpecification& spec) {
    if (!device_) return {};
    auto texture = Texture::create(*device_, toGfxContent(content), spec);
    if (!texture) {
        ES_LOG_ERROR("Failed to create texture from spec");
        return TextureHandle();
    }
    const usize bytes = static_cast<usize>(texture->getWidth()) * texture->getHeight() * 4;
    return textures_.add(std::move(texture), "", bytes);
}

TextureHandle ResourceManager::createTexture(ResourceContent content, u32 width, u32 height,
                                              ConstSpan<u8> pixels, TextureFormat format, bool flipY) {
    if (!device_) return {};
    auto texture = Texture::create(*device_, toGfxContent(content), width, height,
                                   std::span<const u8>(pixels.data(), pixels.size()), format, flipY);
    if (!texture) {
        ES_LOG_ERROR("Failed to create texture from pixels");
        return TextureHandle();
    }
    const usize bytes = static_cast<usize>(width) * height * 4;
    return textures_.add(std::move(texture), "", bytes);
}

TextureHandle ResourceManager::createTextureArray(ResourceContent content, const TextureSpecification& spec,
                                                  ConstSpan<u8> pixels) {
    if (!device_) return {};
    const bool rgba = spec.format == TextureFormat::RGBA8 || spec.format == TextureFormat::SRGB8A8;
    // Check against the source size before multiplying the caller's dimensions.
    if (!rgba || spec.width == 0 || spec.height == 0 || spec.layers == 0
        || spec.width > pixels.size() / 4 / spec.height / spec.layers
        || pixels.size() != static_cast<usize>(spec.width) * spec.height * spec.layers * 4) {
        ES_LOG_ERROR("createTextureArray: {} bytes do not match {} RGBA8 layers of {}x{}",
                     pixels.size(), spec.layers, spec.width, spec.height);
        return TextureHandle();
    }
    auto texture = Texture::createArray(*device_, toGfxContent(content), spec, pixels.data());
    if (!texture) {
        ES_LOG_ERROR("Failed to create texture array");
        return TextureHandle();
    }
    return textures_.add(std::move(texture), "", pixels.size());
}

TextureHandle ResourceManager::createCompressedTexture(ResourceContent content, u32 width, u32 height,
                                                       GfxCompressedFormat format, ConstSpan<u8> data,
                                                       u32 mipLevels) {
    if (!device_) return {};
    auto texture = Texture::createCompressed(*device_, toGfxContent(content), width, height, format,
                                             std::span<const u8>(data.data(), data.size()), mipLevels);
    if (!texture) {
        ES_LOG_ERROR("Failed to create compressed texture");
        return TextureHandle();
    }
    // Residency cost is the on-GPU compressed size, not the RGBA expansion.
    return textures_.add(std::move(texture), "", data.size());
}

TextureHandle ResourceManager::loadTexture(const std::string& path) {
    auto cached = textures_.findByPath(path);
    if (cached.isValid()) {
        textures_.addRef(cached);
        stats_.cacheHits++;
        return cached;
    }

    // Web decodes images JS-side and uploads via createTexture/registerExternalTexture;
    // there is no C++ file-decode path.
    ES_LOG_ERROR("loadTexture from file not supported on Web, use createTexture with pixel data");
    stats_.cacheMisses++;
    return TextureHandle();
}

Texture* ResourceManager::getTexture(TextureHandle handle) {
    return textures_.get(handle);
}

const Texture* ResourceManager::getTexture(TextureHandle handle) const {
    return textures_.get(handle);
}

void ResourceManager::releaseTexture(TextureHandle handle) {
    if (!handle.isValid()) return;
    const bool lastRef = textures_.getRefCount(handle) == 1;
    textures_.release(handle.id());
    // Drop the sidecar metadata + GUID mapping only when the texture is TRULY gone.
    // Under an eviction budget the last release keeps it resident and revivable
    // (findByPath + addRef re-holds the SAME handle), so erasing here would strand
    // a revived texture without its nine-slice metadata / GUID lookup.
    if (lastRef && !textures_.isEvictable(handle)) {
        if (textureMetadata_.erase(handle.id())) ++texture_metadata_revision_;
        for (auto it = guidToTexture_.begin(); it != guidToTexture_.end(); ) {
            if (it->second == handle) {
                it = guidToTexture_.erase(it);
            } else {
                ++it;
            }
        }
    }
}

u32 ResourceManager::getTextureRefCount(TextureHandle handle) const {
    return textures_.getRefCount(handle);
}

TextureHandle ResourceManager::registerExternalTexture(ResourceContent content, u32 glTextureId,
                                                       u32 width, u32 height, usize bytes) {
    if (!device_) return {};
    auto texture = Texture::createFromExternalId(*device_, toGfxContent(content), glTextureId,
                                                 width, height, TextureFormat::RGBA8);
    if (!texture || texture->handle() == ::esengine::TextureHandle::Invalid) {
        ES_LOG_ERROR("Failed to register external texture (GL ID: {})", glTextureId);
        return TextureHandle();
    }
    if (bytes == 0) {
        bytes = static_cast<usize>(width) * height * 4;
    }
    return textures_.add(std::move(texture), "", bytes);
}

TextureHandle ResourceManager::wrapDeviceTexture(::esengine::TextureHandle texture, u32 width, u32 height) {
    if (!device_) return {};
    auto wrapper = Texture::borrow(*device_, texture, width, height);
    if (!wrapper) return {};
    // The owner pays for the memory; a borrow costs the budget nothing.
    return textures_.add(std::move(wrapper), "", 0);
}

bool ResourceManager::adoptTextureContent(TextureHandle target, TextureHandle source) {
    Texture* to = textures_.get(target);
    Texture* from = textures_.get(source);
    if (!to || !from || !to->adoptContent(*from)) return false;
    textures_.transferResidentBytes(target, source);
    return true;
}

std::vector<ResourceManager::OwedTexture> ResourceManager::texturesAwaitingReupload() const {
    std::vector<OwedTexture> out;
    if (!device_) return out;
    const std::vector<GfxOwedContent> owed = device_->owedContent();
    if (owed.empty()) return out;
    textures_.forEachAlive([&](TextureHandle handle, const Texture& texture) {
        for (const GfxOwedContent& entry : owed) {
            if (entry.kind == GfxOwedContent::Kind::Texture && entry.id == texture.getId()) {
                out.push_back({handle, static_cast<ResourceContent>(entry.provider)});
                break;
            }
        }
    });
    return out;
}

void ResourceManager::forgoTextureContent(TextureHandle handle) {
    const Texture* texture = textures_.get(handle);
    if (!device_ || !texture) return;
    for (const GfxOwedContent& entry : device_->owedContent()) {
        if (entry.kind == GfxOwedContent::Kind::Texture && entry.id == texture->getId()) {
            device_->forgoContent(entry);
            return;
        }
    }
}

void ResourceManager::restoreTextureContent(TextureHandle handle) {
    const Texture* texture = textures_.get(handle);
    if (!device_ || !texture) return;
    for (const GfxOwedContent& entry : device_->owedContent()) {
        if (entry.kind == GfxOwedContent::Kind::Texture && entry.id == texture->getId()) {
            device_->restoreContent(entry);
            return;
        }
    }
}

u32 ResourceManager::textureNativeId(TextureHandle handle) const {
    const Texture* texture = textures_.get(handle);
    return device_ && texture ? device_->nativeTextureName(texture->handle()) : 0;
}

void ResourceManager::registerTextureWithPath(TextureHandle handle, const std::string& path) {
    if (handle.isValid() && !path.empty()) {
        textures_.setPath(handle, path);
    }
}

const std::string& ResourceManager::getTexturePath(TextureHandle handle) const {
    return textures_.getPath(handle);
}

void ResourceManager::setTextureBudget(usize bytes) {
    textures_.setBudget(bytes);
}

void ResourceManager::setRetainedBudget(usize bytes) {
    if (device_) device_->setRetainedBudget(bytes);
}

TextureHandle ResourceManager::acquireTextureByPath(const std::string& path) {
    auto handle = textures_.findByPath(path);
    if (!handle.isValid()) {
        ++stats_.cacheMisses;
        return handle;
    }
    // A texture still owed its content does not hold this path's pixels, so a
    // residency hit would answer the re-upload with the very thing it replaces —
    // a recovery that confirms itself and draws blank. Empty at rest.
    const Texture* texture = textures_.get(handle);
    for (const GfxOwedContent& entry : device_ ? device_->owedContent() : std::vector<GfxOwedContent>{}) {
        if (texture && entry.kind == GfxOwedContent::Kind::Texture && entry.id == texture->getId()) {
            ++stats_.cacheMisses;
            return TextureHandle{};
        }
    }
    // The cache decision a shipped build makes: it decodes in the host and
    // registers an id, so this is the one place a texture request avoids an
    // upload. loadTexture, which also counts, is a path only BitmapFont takes.
    ++stats_.cacheHits;
    textures_.addRef(handle);
    return handle;
}

bool ResourceManager::invalidateTexturePath(const std::string& path) {
    return textures_.invalidatePath(path);
}

usize ResourceManager::trimTextureCache() {
    return textures_.trimEvictables();
}

TextureHandle ResourceManager::loadTextureByGUID(const std::string& guid, const std::string& path) {
    auto it = guidToTexture_.find(guid);
    if (it != guidToTexture_.end() && it->second.isValid()) {
        textures_.addRef(it->second);
        stats_.cacheHits++;
        return it->second;
    }

    TextureHandle handle = loadTexture(path);
    if (handle.isValid()) {
        guidToTexture_[guid] = handle;
    }
    return handle;
}

TextureHandle ResourceManager::getTextureByGUID(const std::string& guid) const {
    auto it = guidToTexture_.find(guid);
    if (it != guidToTexture_.end()) {
        return it->second;
    }
    return TextureHandle();
}

void ResourceManager::releaseTextureByGUID(const std::string& guid) {
    auto it = guidToTexture_.find(guid);
    if (it != guidToTexture_.end()) {
        releaseTexture(it->second);
        guidToTexture_.erase(it);
    }
}

// =============================================================================
// Texture Metadata
// =============================================================================

void ResourceManager::setTextureMetadata(TextureHandle handle, const TextureMetadata& metadata) {
    if (handle.isValid()) {
        textureMetadata_[handle.id()] = metadata;
        ++texture_metadata_revision_;
    }
}

const TextureMetadata* ResourceManager::getTextureMetadata(TextureHandle handle) const {
    if (!handle.isValid()) return nullptr;
    auto it = textureMetadata_.find(handle.id());
    if (it != textureMetadata_.end()) {
        return &it->second;
    }
    return nullptr;
}

bool ResourceManager::hasTextureMetadata(TextureHandle handle) const {
    if (!handle.isValid()) return false;
    return textureMetadata_.find(handle.id()) != textureMetadata_.end();
}

void ResourceManager::removeTextureMetadata(TextureHandle handle) {
    if (handle.isValid()) {
        if (textureMetadata_.erase(handle.id())) ++texture_metadata_revision_;
    }
}

// =============================================================================
// Vertex Buffer Resources
// =============================================================================

VertexBufferHandle ResourceManager::createVertexBuffer(GfxContent content, u32 sizeBytes) {
    if (!device_) return {};
    auto buffer = VertexBuffer::create(*device_, content, sizeBytes);
    if (!buffer) {
        ES_LOG_ERROR("Failed to create dynamic vertex buffer");
        return VertexBufferHandle();
    }
    return vertexBuffers_.add(std::move(buffer));
}

VertexBuffer* ResourceManager::getVertexBuffer(VertexBufferHandle handle) {
    return vertexBuffers_.get(handle);
}

const VertexBuffer* ResourceManager::getVertexBuffer(VertexBufferHandle handle) const {
    return vertexBuffers_.get(handle);
}

void ResourceManager::releaseVertexBuffer(VertexBufferHandle handle) {
    if (handle.isValid()) {
        vertexBuffers_.release(handle.id());
    }
}

// =============================================================================
// Mesh Resources
// =============================================================================

namespace {

}  // namespace

bool ResourceManager::realizeMesh(Mesh& mesh, ConstSpan<u8> vertexBytes, ConstSpan<u32> indices,
                                 ConstSpan<GfxVertexAttribute> channels, u32 vertexStride,
                                 const glm::vec3& localMin, const glm::vec3& localMax,
                                 ConstSpan<f32> inverseBind, const MeshMorphSource& morph) {
    if (!device_ || vertexBytes.empty() || indices.empty() || channels.empty()) return false;

    // Every mesh shader reads a colour, and a layout without one is a pipeline WebGPU
    // refuses (WebGL2 reads black). A producer that wrote none meant white, so the
    // channel is added here, where every mesh reaches the device.
    std::vector<u8> coloredBytes;
    std::vector<GfxVertexAttribute> coloredChannels;
    const bool hasColor = std::any_of(channels.begin(), channels.end(), [](const GfxVertexAttribute& c) {
        return c.location == static_cast<u32>(MeshChannel::Color);
    });
    if (!hasColor && vertexStride > 0) {
        const usize count = vertexBytes.size() / vertexStride;
        const u32 colorOffset = (vertexStride + 3u) & ~3u;
        const u32 stride = colorOffset + 4u;
        coloredBytes.assign(count * stride, 0);
        for (usize v = 0; v < count; ++v) {
            std::memcpy(&coloredBytes[v * stride], &vertexBytes[v * vertexStride], vertexStride);
            std::memset(&coloredBytes[v * stride + colorOffset], 0xFF, 4);
        }
        coloredChannels.assign(channels.begin(), channels.end());
        GfxVertexAttribute color;
        color.location = static_cast<u32>(MeshChannel::Color);
        color.components = 4;
        color.type = GfxDataType::UnsignedByte;
        color.normalized = true;
        color.offset = colorOffset;
        coloredChannels.push_back(color);
        vertexBytes = ConstSpan<u8>(coloredBytes);
        channels = ConstSpan<GfxVertexAttribute>(coloredChannels);
        vertexStride = stride;
    }

    // The mesh describes its own vertices and nothing else: the per-object
    // transform reaches the shader through the frame's record texture, which is
    // what leaves every slot above the mesh channels free.
    VertexLayoutDesc layout;
    // A channel no shader reads stays out of the layout (meshShaderReads): it
    // would spend an attribute slot and a fetch per vertex. The stride is
    // unchanged, so the bytes remain for whoever starts reading them.
    u32 bound = 0;
    for (const GfxVertexAttribute& c : channels) {
        if (!meshShaderReads(static_cast<MeshChannel>(c.location))) continue;
        if (bound >= MAX_VERTEX_ATTRIBUTES) {
            ES_LOG_ERROR("realizeMesh: {} bound channels exceeds the layout budget", bound + 1);
            return false;
        }
        layout.attributes[bound] = c;
        layout.attributes[bound].bufferSlot = 0;
        ++bound;
    }
    bool hasNormals = false;
    bool skinned = false;
    bool lightmapUV = false;
    bool tangentChannel = false;
    for (const GfxVertexAttribute& c : channels) {
        if (c.location == static_cast<u32>(MeshChannel::Normal)) hasNormals = true;
        if (c.location == static_cast<u32>(MeshChannel::Joints)) skinned = true;
        if (c.location == static_cast<u32>(MeshChannel::TexCoord1)) lightmapUV = true;
        if (c.location == static_cast<u32>(MeshChannel::Tangent)) tangentChannel = true;
    }
    skinned = skinned && !inverseBind.empty();
    // Bones move a character and a bake cannot hold one still, so a skinned mesh
    // reads no atlas however many UV sets it carries — and its record stays the
    // tint alone.
    const bool lightmapped = lightmapUV && !skinned;

    layout.strides[0] = vertexStride;
    layout.attributeCount = bound;

    // The old records go only once the new ones stand: a rematerialization that
    // fails half-way must leave the mesh as it found it, not stripped of the
    // realization it still had.
    const VertexBufferHandle previousVertices = mesh.vertices;
    const IndexBufferHandle previousIndices = mesh.indices;
    const IndexBufferHandle previousEdges = mesh.edges;
    const VertexLayoutHandle previousLayout = mesh.layout;
    const u32 previousPage = mesh.arenaPage, previousFirstVertex = mesh.arenaFirstVertex, previousVertexCount = mesh.vertexCount;
    const u32 previousFirstIndex = mesh.firstIndex, previousIndexCount = mesh.indexCount;

    // A replayable mesh is refilled by its source; one built in this process has
    // no other copy, so the device keeps it.
    const GfxContent content = mesh.recovery == MeshRecovery::SourceReplayable
        ? toGfxContent(ResourceContent::Mesh)
        : GfxContent::retained();

    // A page shared with the meshes of its vertex shape, where it can have one: drawn one after another, they switch no vertex
    // array, buffer or pipeline. Not a mesh that reads its own vertex number (morph deltas are found by gl_VertexID, which a
    // page's numbering would shift), and not one the device has to keep the bytes of (a page is written in parts, and kept
    // whole would keep every mesh in it twice).
    const bool morphs = morph.targetCount > 0 && !morph.deltas.empty();
    MeshArena::Slot slot;
    MeshArena::Binding shared;
    // Not a skinned one either: the skin cache draws it from a copy of its own vertices alone, which a page's numbering
    // would not index.
    const bool placed = mesh.recovery == MeshRecovery::SourceReplayable && !morphs && !skinned
        && meshArena_.place(layout, content, vertexBytes, vertexStride, indices, slot, shared);

    VertexBufferHandle vertices;
    IndexBufferHandle indices_handle;
    BufferHandle vertexBufferId = shared.vertexBuffer;
    BufferHandle indexBufferId = shared.indexBuffer;
    VertexLayoutHandle layoutHandle = shared.layout;
    if (!placed) {
        vertices = createVertexBuffer(content, vertexBytes);
        indices_handle = createIndexBuffer(content, indices);
        const VertexBuffer* vb = getVertexBuffer(vertices);
        const IndexBuffer* ib = getIndexBuffer(indices_handle);
        layoutHandle = device_->createVertexLayout(layout);
        // A pool record is not a GPU object. An allocation the device refused still
        // lands in the pool, so its handle reads as valid while naming nothing — the
        // shape in which a failure becomes a mesh that silently draws no triangles.
        if (!vb || !ib || vb->handle() == BufferHandle::Invalid
            || ib->handle() == BufferHandle::Invalid || layoutHandle == VertexLayoutHandle::Invalid) {
            releaseVertexBuffer(vertices);
            releaseIndexBuffer(indices_handle);
            device_->deleteVertexLayout(layoutHandle);
            return false;
        }
        vertexBufferId = vb->handle();
        indexBufferId = ib->handle();
    }

    // The edges follow the triangles' own content policy, and a failure to make them
    // costs the wireframe view, never the mesh.
    IndexBufferHandle edgeHandle;
    u32 edgeCount = 0;
    if (meshEdges_) {
        std::vector<u32> lines = distinctMeshEdges(indices);
        // The edges index the same vertices as the triangles, so they are rebased onto a page's as the triangles were.
        if (placed) for (u32& index : lines) index += slot.firstVertex;
        edgeHandle = createIndexBuffer(content, ConstSpan<u32>(lines));
        const IndexBuffer* eb = getIndexBuffer(edgeHandle);
        if (eb && eb->handle() != BufferHandle::Invalid) {
            edgeCount = static_cast<u32>(lines.size());
        } else {
            releaseIndexBuffer(edgeHandle);
            edgeHandle = IndexBufferHandle();
        }
    }

    releaseMeshGeometry(previousVertices, previousIndices, previousLayout, previousPage, previousFirstVertex,
                        previousVertexCount, previousFirstIndex, previousIndexCount);
    releaseIndexBuffer(previousEdges);

    mesh.edges = edgeHandle;
    mesh.edgeIndexBuffer = edgeCount > 0 ? getIndexBuffer(edgeHandle)->handle() : BufferHandle::Invalid;
    mesh.edgeIndexCount = edgeCount;
    mesh.vertices = vertices;
    mesh.indices = indices_handle;
    mesh.vertexBuffer = vertexBufferId;
    mesh.indexBuffer = indexBufferId;
    mesh.layout = layoutHandle;
    mesh.indexCount = static_cast<u32>(indices.size());
    mesh.firstIndex = placed ? slot.firstIndex : 0;
    mesh.arenaPage = placed ? slot.page : 0;
    mesh.arenaFirstVertex = placed ? slot.firstVertex : 0;
    mesh.hasNormals = hasNormals;
    mesh.hasLightmapUV = lightmapped;
    // A tangent frame is a frame OF the normal: one without a normal to square it to is not read.
    mesh.hasTangents = tangentChannel && hasNormals;
    mesh.localMin = localMin;
    mesh.localMax = localMax;
    {
        const GfxVertexAttribute* position = nullptr;
        const GfxVertexAttribute* uv = nullptr;
        for (const GfxVertexAttribute& c : channels) {
            if (c.location == static_cast<u32>(MeshChannel::Position) && c.type == GfxDataType::Float && c.components >= 3) position = &c;
            if (c.location == static_cast<u32>(MeshChannel::TexCoord0) && c.type == GfxDataType::Float && c.components >= 2) uv = &c;
        }
        mesh.uvDensity = position && uv
            ? meshUvDensity(vertexBytes.data(), vertexBytes.size(), vertexStride, position->offset, uv->offset, indices.data(), indices.size())
            : 0.0f;
    }
    mesh.inverseBind.clear();
    if (skinned) {
        const usize joints = inverseBind.size() / 16;
        mesh.inverseBind.resize(joints);
        std::memcpy(mesh.inverseBind.data(), inverseBind.data(), joints * sizeof(glm::mat4));
    }
    mesh.vertexCount = vertexStride > 0 ? static_cast<u32>(vertexBytes.size()) / vertexStride : 0;
    // What the skin cache skins (SkinCache.hpp): the vertices as uploaded, and where in one each channel it reads sits.
    mesh.skinSource.reset();
    mesh.skinIndices.reset();
    mesh.skinLayout = MeshSkinLayout{};
    if (skinned) {
        mesh.skinSource = std::make_shared<const std::vector<u8>>(vertexBytes.data(), vertexBytes.data() + vertexBytes.size());
        mesh.skinIndices = std::make_shared<const std::vector<u32>>(indices.data(), indices.data() + indices.size());
        mesh.skinLayout.stride = vertexStride;
        for (const GfxVertexAttribute& c : channels) {
            const auto at = static_cast<i32>(c.offset);
            switch (static_cast<MeshChannel>(c.location)) {
            case MeshChannel::Position: if (c.type == GfxDataType::Float && c.components >= 3) mesh.skinLayout.position = at; break;
            case MeshChannel::Normal:   if (c.type == GfxDataType::Float && c.components >= 3) mesh.skinLayout.normal = at; break;
            case MeshChannel::Tangent:  if (c.type == GfxDataType::Float && c.components >= 4) mesh.skinLayout.tangent = at; break;
            case MeshChannel::Joints:
                mesh.skinLayout.joints = at;
                mesh.skinLayout.jointBytes = c.type == GfxDataType::UnsignedByte ? 1 : 2;
                break;
            case MeshChannel::Weights:
                mesh.skinLayout.weights = at;
                mesh.skinLayout.weightKind = c.type == GfxDataType::Float ? 2 : c.type == GfxDataType::UnsignedShort ? 1 : 0;
                break;
            default: break;
            }
        }
    }
    mesh.clusters.reset();
    mesh.skinChunks.clear();
    mesh.skinChunkBones.clear();
    mesh.revision = nextRevision();
    meshes_revision_ = mesh.revision;

    // The shapes, last: geometry that draws is worth having even when the deltas
    // behind it are refused, and the refusal leaves a mesh in its authored shape
    // rather than no mesh at all.
    const esengine::TextureHandle previousMorph = mesh.morphTexture;
    mesh.morphTexture = esengine::TextureHandle::Invalid;
    mesh.morphTargetCount = 0;
    mesh.morphHasNormals = false;
    if (morph.targetCount > 0 && !morph.deltas.empty()) {
        mesh.morphTexture = createMorphTexture(content, morph, mesh.vertexCount);
        if (mesh.morphTexture != esengine::TextureHandle::Invalid) {
            mesh.morphTargetCount = morph.targetCount;
            mesh.morphHasNormals = morph.hasNormals;
        }
    }
    if (previousMorph != esengine::TextureHandle::Invalid) device_->deleteTexture(previousMorph);
    return true;
}

/**
 * @brief One mesh's deltas as a texture the vertex stage reads.
 *
 * @details A row per MORPH_TEXTURE_WIDTH texels rather than per target: a target
 *          of ten thousand vertices would ask for a texture wider than any
 *          device guarantees. Half precision because a delta is an offset off a
 *          coordinate the vertex already carries at full precision.
 */
esengine::TextureHandle ResourceManager::createMorphTexture(GfxContent content, const MeshMorphSource& morph,
                                                            u32 vertexCount) {
    if (!device_ || vertexCount == 0) return esengine::TextureHandle::Invalid;
    const u32 perVertex = morph.hasNormals ? 2u : 1u;
    const u32 components = morph.hasNormals ? 6u : 3u;
    const u64 texels = static_cast<u64>(morph.targetCount) * vertexCount * perVertex;
    if (morph.deltas.size() < static_cast<u64>(morph.targetCount) * vertexCount * components) {
        ES_LOG_WARN("mesh morph: {} deltas describe fewer than {} targets over {} vertices;"
                    " drawing the authored shape",
                    morph.deltas.size(), morph.targetCount, vertexCount);
        return esengine::TextureHandle::Invalid;
    }
    if (texels > MORPH_MAX_TEXELS) {
        ES_LOG_WARN("mesh morph: {} targets over {} vertices needs {} texels and the largest"
                    " texture here holds {}; drawing the authored shape",
                    morph.targetCount, vertexCount, texels, MORPH_MAX_TEXELS);
        return esengine::TextureHandle::Invalid;
    }

    const u32 height = static_cast<u32>((texels + MORPH_TEXTURE_WIDTH - 1) / MORPH_TEXTURE_WIDTH);
    std::vector<u16> pixels(static_cast<usize>(MORPH_TEXTURE_WIDTH) * height * 4, 0);
    for (u32 t = 0; t < morph.targetCount; ++t) {
        for (u32 v = 0; v < vertexCount; ++v) {
            const usize src = (static_cast<usize>(t) * vertexCount + v) * components;
            const usize dst = (static_cast<usize>(t) * vertexCount + v) * perVertex * 4;
            for (u32 c = 0; c < 3; ++c) pixels[dst + c] = packHalf(morph.deltas[src + c]);
            if (!morph.hasNormals) continue;
            for (u32 c = 0; c < 3; ++c) pixels[dst + 4 + c] = packHalf(morph.deltas[src + 3 + c]);
        }
    }

    TextureDesc desc;
    desc.width = MORPH_TEXTURE_WIDTH;
    desc.height = height;
    desc.format = GfxPixelFormat::RGBA16F;
    // Fetched by texel index, never filtered: a value between two deltas belongs
    // to no vertex, and asking for one is how a half-texel offset gets invented.
    desc.minFilter = TextureFilter::Nearest;
    desc.magFilter = TextureFilter::Nearest;
    desc.wrapS = TextureWrap::ClampToEdge;
    desc.wrapT = TextureWrap::ClampToEdge;
    desc.mipmaps = false;
    return device_->createTexture(desc, content, pixels.data());
}

MeshHandle ResourceManager::createMesh(ConstSpan<u8> vertexBytes, ConstSpan<u32> indices,
                                       ConstSpan<GfxVertexAttribute> channels, u32 vertexStride,
                                       const glm::vec3& localMin, const glm::vec3& localMax,
                                       MeshRecovery recovery, ConstSpan<f32> inverseBind,
                                       const MeshMorphSource& morph) {
    auto mesh = makeUnique<Mesh>();
    mesh->recovery = recovery;
    if (!realizeMesh(*mesh, vertexBytes, indices, channels, vertexStride,
                     localMin, localMax, inverseBind, morph)) {
        return MeshHandle();
    }
    return meshes_.add(std::move(mesh));
}

MeshHandle ResourceManager::createMesh(MeshHandle source, ConstSpan<u32> indices, MeshRecovery recovery) {
    const Mesh* from = meshes_.get(source);
    if (!from || from->isBorrowing() || !from->hasRealization()) {
        ES_LOG_ERROR("createMesh: handle {} names no realized mesh of its own vertices to borrow", source.id());
        return MeshHandle();
    }
    if (indices.empty() || indices.size() % 3 != 0) {
        ES_LOG_ERROR("createMesh: {} indices borrowing mesh {} are no whole triangles", indices.size(), source.id());
        return MeshHandle();
    }
    for (const u32 index : indices) {
        if (index >= from->vertexCount) {
            ES_LOG_ERROR("createMesh: an index borrowing mesh {} names vertex {} of its {}", source.id(), index, from->vertexCount);
            return MeshHandle();
        }
    }
    auto mesh = makeUnique<Mesh>();
    mesh->recovery = recovery;
    mesh->borrowsFrom = source.id();
    mesh->borrowedIndices.assign(indices.begin(), indices.end());
    if (!followSource(*mesh, *from)) return MeshHandle();
    return meshes_.add(std::move(mesh));
}

bool ResourceManager::followSource(Mesh& mesh, const Mesh& source) {
    std::vector<u32> numbered(mesh.borrowedIndices);
    if (source.arenaFirstVertex != 0) for (u32& index : numbered) index += source.arenaFirstVertex;
    // Not kept twice: a source replayed after a loss is realized again, and that puts these back from borrowedIndices
    // (refreshBorrowers). Only a source the device keeps, which nothing replays, has the device keep these too.
    const GfxContent content = source.recovery == MeshRecovery::SourceReplayable
        ? toGfxContent(ResourceContent::Mesh)
        : GfxContent::retained();
    const IndexBufferHandle indices = createIndexBuffer(content, ConstSpan<u32>(numbered));
    const IndexBuffer* ib = getIndexBuffer(indices);
    if (!ib || ib->handle() == BufferHandle::Invalid) {
        releaseIndexBuffer(indices);
        return false;
    }
    releaseIndexBuffer(mesh.indices);
    mesh.indices = indices;
    mesh.indexBuffer = ib->handle();
    mesh.indexCount = static_cast<u32>(numbered.size());
    mesh.firstIndex = 0;
    mesh.vertexBuffer = source.vertexBuffer;
    mesh.layout = source.layout;
    mesh.vertexCount = source.vertexCount;
    mesh.hasNormals = source.hasNormals;
    mesh.hasLightmapUV = source.hasLightmapUV;
    mesh.hasTangents = source.hasTangents;
    mesh.uvDensity = source.uvDensity;
    mesh.localMin = source.localMin;
    mesh.localMax = source.localMax;
    mesh.revision = nextRevision();
    meshes_revision_ = mesh.revision;
    return true;
}

void ResourceManager::refreshBorrowers(MeshHandle source, bool released) {
    const Mesh* from = released ? nullptr : meshes_.get(source);
    meshes_.forEachAlive([&](MeshHandle, Mesh& mesh) {
        if (mesh.borrowsFrom != source.id()) return;
        if (from && followSource(mesh, *from)) return;
        // Its source is gone (or could not be followed): it keeps its indices and draws nothing, rather than another
        // mesh's vertices through a buffer handle that no longer names its source's.
        mesh.vertexBuffer = BufferHandle::Invalid;
        mesh.layout = VertexLayoutHandle::Invalid;
        if (released) mesh.borrowsFrom = 0;
        mesh.revision = nextRevision();
        meshes_revision_ = mesh.revision;
    });
}

bool ResourceManager::rematerializeMesh(MeshHandle target, ConstSpan<u8> vertexBytes,
                                        ConstSpan<u32> indices,
                                        ConstSpan<GfxVertexAttribute> channels, u32 vertexStride,
                                        const glm::vec3& localMin, const glm::vec3& localMax,
                                        ConstSpan<f32> inverseBind, const MeshMorphSource& morph) {
    Mesh* mesh = meshes_.get(target);
    if (!mesh) {
        ES_LOG_ERROR("rematerializeMesh: handle {} names no live mesh", target.id());
        return false;
    }
    // A producer's answer is given once, at mint. Recovery replaces geometry; it
    // never gets to decide that geometry is recoverable.
    if (mesh->recovery != MeshRecovery::SourceReplayable) {
        ES_LOG_ERROR("rematerializeMesh: mesh {} is host-only and has no source to replay",
                     target.id());
        return false;
    }
    if (!realizeMesh(*mesh, vertexBytes, indices, channels, vertexStride,
                     localMin, localMax, inverseBind, morph)) {
        ES_LOG_ERROR("rematerializeMesh: mesh {} could not be rebuilt; it stays owed",
                     target.id());
        return false;
    }
    refreshBorrowers(target, false);
    return true;
}

bool ResourceManager::setMeshSkinChunks(MeshHandle target, std::vector<MeshSkinChunk> chunks, std::vector<u16> bones) {
    Mesh* mesh = meshes_.get(target);
    if (!mesh || !mesh->isSkinned()) {
        ES_LOG_ERROR("setMeshSkinChunks: handle {} names no live skinned mesh", target.id());
        return false;
    }
    u32 next = 0;
    for (const MeshSkinChunk& chunk : chunks) {
        const bool ok = chunk.firstIndex == next && chunk.indexCount > 0 && chunk.indexCount % 3 == 0
            && chunk.boneCount > 0 && chunk.boneCount <= MESH_MAX_BONES
            && static_cast<usize>(chunk.boneOffset) + chunk.boneCount <= bones.size();
        if (!ok) {
            ES_LOG_ERROR("setMeshSkinChunks: mesh {} was given a chunk at index {} of {} indices and {} bones; drawn as before",
                         target.id(), chunk.firstIndex, chunk.indexCount, chunk.boneCount);
            return false;
        }
        next += chunk.indexCount;
    }
    if (next != mesh->indexCount) {
        ES_LOG_ERROR("setMeshSkinChunks: mesh {}'s chunks cover {} of its {} indices; drawn as before", target.id(), next, mesh->indexCount);
        return false;
    }
    for (const u16 bone : bones) {
        if (bone >= mesh->inverseBind.size()) {
            ES_LOG_ERROR("setMeshSkinChunks: mesh {} has {} joints and a chunk names joint {}; drawn as before",
                         target.id(), mesh->inverseBind.size(), bone);
            return false;
        }
    }
    mesh->skinChunks = std::move(chunks);
    mesh->skinChunkBones = std::move(bones);
    mesh->revision = nextRevision();
    meshes_revision_ = mesh->revision;
    return true;
}

bool ResourceManager::setMeshClusters(MeshHandle target, lod::ClusterHierarchy hierarchy) {
    Mesh* mesh = meshes_.get(target);
    if (!mesh) {
        ES_LOG_ERROR("setMeshClusters: handle {} names no live mesh", target.id());
        return false;
    }
    if (!lod::clusterHierarchyValid(hierarchy, mesh->vertexCount)) {
        ES_LOG_ERROR("setMeshClusters: mesh {} was given a hierarchy that names what it does not have; it is drawn whole",
                     target.id());
        return false;
    }
    mesh->clusters = std::make_shared<const lod::ClusterHierarchy>(std::move(hierarchy));
    mesh->revision = nextRevision();
    meshes_revision_ = mesh->revision;
    return true;
}

Mesh* ResourceManager::getMesh(MeshHandle handle) {
    return meshes_.get(handle);
}

const Mesh* ResourceManager::getMesh(MeshHandle handle) const {
    return meshes_.get(handle);
}

std::vector<ResourceManager::MeshRealization> ResourceManager::meshRealizations() {
    std::vector<MeshRealization> out;
    const std::vector<GfxOwedContent> owed = device_ ? device_->owedContent() : std::vector<GfxOwedContent>{};
    meshes_.forEachAlive([&](MeshHandle handle, Mesh& mesh) {
        out.push_back({handle.id(), mesh.hasRealization() && !meshOwed(mesh, owed)});
    });
    return out;
}

std::vector<MeshHandle> ResourceManager::meshesAwaitingRematerialization() const {
    std::vector<MeshHandle> out;
    if (!device_) return out;
    const std::vector<GfxOwedContent> owed = device_->owedContent();
    if (owed.empty()) return out;
    meshes_.forEachAlive([&](MeshHandle handle, const Mesh& mesh) {
        // A borrowing mesh's own indices are kept by the device; its vertices come back with its source's.
        if (mesh.isBorrowing()) return;
        if (meshOwed(mesh, owed)) out.push_back(handle);
    });
    return out;
}

void ResourceManager::releaseMeshGeometry(VertexBufferHandle vertices, IndexBufferHandle indices, VertexLayoutHandle layout,
                                          u32 arenaPage, u32 arenaFirstVertex, u32 vertexCount, u32 firstIndex,
                                          u32 indexCount) {
    if (arenaPage != 0) {
        // The page's buffers and layout are the page's: the mesh gives back its ranges, and the last one out deletes the page.
        meshArena_.free({arenaPage, arenaFirstVertex, vertexCount, firstIndex, indexCount});
        return;
    }
    // The RHI creates a distinct layout for each realization, owned by this mesh.
    if (device_) device_->deleteVertexLayout(layout);
    releaseVertexBuffer(vertices);
    releaseIndexBuffer(indices);
}

void ResourceManager::releaseMesh(MeshHandle handle) {
    Mesh* mesh = meshes_.get(handle);
    if (!mesh) return;
    meshes_revision_ = nextRevision();
    if (mesh->isBorrowing() || !mesh->borrowedIndices.empty()) {
        // Its vertices and layout are its source's: only the indices are its own.
        releaseIndexBuffer(mesh->indices);
        meshes_.release(handle.id());
        return;
    }
    refreshBorrowers(handle, true);
    releaseMeshGeometry(mesh->vertices, mesh->indices, mesh->layout, mesh->arenaPage, mesh->arenaFirstVertex,
                        mesh->vertexCount, mesh->firstIndex, mesh->indexCount);
    releaseIndexBuffer(mesh->edges);
    // The delta texture IS the mesh's own — nothing shares it, unlike the layout.
    if (mesh->morphTexture != esengine::TextureHandle::Invalid && device_) {
        device_->deleteTexture(mesh->morphTexture);
    }
    meshes_.release(handle.id());
}

// =============================================================================
// Environment Resources
// =============================================================================

EnvironmentHandle ResourceManager::createEnvironment(ConstSpan<f32> irradiance,
                                                     TextureHandle specular, f32 faceSize,
                                                     u32 mipCount, f32 maxRange, u32 columns) {
    if (irradiance.size() != 27) {
        ES_LOG_ERROR("createEnvironment: {} coefficients, want 27", irradiance.size());
        return EnvironmentHandle();
    }
    auto environment = std::make_unique<Environment>();
    for (usize i = 0; i < 9; ++i) {
        environment->irradiance[i] = {irradiance[i * 3], irradiance[i * 3 + 1],
                                      irradiance[i * 3 + 2]};
    }
    environment->specular = specular;
    environment->faceSize = faceSize;
    environment->mipCount = mipCount;
    environment->maxRange = maxRange;
    environment->columns = std::max(columns, 1u);
    return environments_.add(std::move(environment));
}

Environment* ResourceManager::getEnvironment(EnvironmentHandle handle) {
    return environments_.get(handle);
}

const Environment* ResourceManager::getEnvironment(EnvironmentHandle handle) const {
    return environments_.get(handle);
}

void ResourceManager::releaseEnvironment(EnvironmentHandle handle) {
    environments_.release(handle.id());
}

ProbeVolumeHandle ResourceManager::createProbeVolume(const glm::ivec3& resolution,
                                                     ConstSpan<f32> irradiance) {
    auto volume = std::make_unique<ProbeVolume>();
    volume->resolution = resolution;
    const usize want = static_cast<usize>(volume->probeCount()) * 27;
    if (want == 0 || irradiance.size() != want) {
        ES_LOG_ERROR("createProbeVolume: {}x{}x{} probes want {} coefficients, got {}",
                     resolution.x, resolution.y, resolution.z, want, irradiance.size());
        return ProbeVolumeHandle();
    }
    volume->irradiance.resize(want / 3);
    for (usize i = 0; i < volume->irradiance.size(); ++i) {
        volume->irradiance[i] = {irradiance[i * 3], irradiance[i * 3 + 1], irradiance[i * 3 + 2]};
    }
    volume->revision = ProbeVolume::nextRevision();
    return probeVolumes_.add(std::move(volume));
}

ProbeVolumeHandle ResourceManager::createProbeVolumeBricks(const glm::ivec3& resolution, ConstSpan<i32> bricks,
                                                           ConstSpan<f32> irradiance) {
    auto volume = std::make_unique<ProbeVolume>();
    volume->resolution = resolution;
    std::vector<glm::ivec4> list(bricks.size() / 4);
    for (usize b = 0; b < list.size(); ++b) {
        list[b] = {bricks[b * 4], bricks[b * 4 + 1], bricks[b * 4 + 2], bricks[b * 4 + 3]};
    }
    if (bricks.size() % 4 != 0 || !volume->setBricks(std::move(list))) {
        ES_LOG_ERROR("createProbeVolumeBricks: {} brick ints do not tile a {}x{}x{} grid",
                     bricks.size(), resolution.x, resolution.y, resolution.z);
        return ProbeVolumeHandle();
    }
    const usize want = static_cast<usize>(volume->probeCount()) * 27;
    if (irradiance.size() != want) {
        ES_LOG_ERROR("createProbeVolumeBricks: {} bricks want {} coefficients, got {}",
                     volume->bricks.size(), want, irradiance.size());
        return ProbeVolumeHandle();
    }
    volume->irradiance.resize(want / 3);
    for (usize i = 0; i < volume->irradiance.size(); ++i) {
        volume->irradiance[i] = {irradiance[i * 3], irradiance[i * 3 + 1], irradiance[i * 3 + 2]};
    }
    volume->revision = ProbeVolume::nextRevision();
    return probeVolumes_.add(std::move(volume));
}

ProbeVolume* ResourceManager::getProbeVolume(ProbeVolumeHandle handle) {
    return probeVolumes_.get(handle);
}

const ProbeVolume* ResourceManager::getProbeVolume(ProbeVolumeHandle handle) const {
    return probeVolumes_.get(handle);
}

void ResourceManager::releaseProbeVolume(ProbeVolumeHandle handle) {
    probeVolumes_.release(handle.id());
}

// =============================================================================
// Index Buffer Resources
// =============================================================================

IndexBufferHandle ResourceManager::createIndexBuffer(GfxContent content, ConstSpan<u32> indices) {
    if (!device_) return {};
    auto buffer = IndexBuffer::create(*device_, content, indices.data(), static_cast<u32>(indices.size()));
    if (!buffer) {
        ES_LOG_ERROR("Failed to create index buffer (u32)");
        return IndexBufferHandle();
    }
    return indexBuffers_.add(std::move(buffer));
}

IndexBufferHandle ResourceManager::createIndexBuffer(GfxContent content, ConstSpan<u16> indices) {
    if (!device_) return {};
    auto buffer = IndexBuffer::create(*device_, content, indices.data(), static_cast<u32>(indices.size()));
    if (!buffer) {
        ES_LOG_ERROR("Failed to create index buffer (u16)");
        return IndexBufferHandle();
    }
    return indexBuffers_.add(std::move(buffer));
}

IndexBuffer* ResourceManager::getIndexBuffer(IndexBufferHandle handle) {
    return indexBuffers_.get(handle);
}

const IndexBuffer* ResourceManager::getIndexBuffer(IndexBufferHandle handle) const {
    return indexBuffers_.get(handle);
}

void ResourceManager::releaseIndexBuffer(IndexBufferHandle handle) {
    if (handle.isValid()) {
        indexBuffers_.release(handle.id());
    }
}

// =============================================================================
// Bitmap Font Resources
// =============================================================================

BitmapFontHandle ResourceManager::loadBitmapFont(const std::string& fntPath) {
    auto cached = fonts_.findByPath(fntPath);
    if (cached.isValid()) {
        fonts_.addRef(cached);
        stats_.cacheHits++;
        return cached;
    }

    // Web has no filesystem font-decode path; fonts come via createBitmapFont
    // with content + texture already supplied from JS.
    ES_LOG_ERROR("loadBitmapFont from file not supported on Web");
    stats_.cacheMisses++;
    return BitmapFontHandle();
}

BitmapFontHandle ResourceManager::createBitmapFont(const std::string& fntContent,
                                                     TextureHandle texture,
                                                     u32 texWidth, u32 texHeight) {
    auto font = makeUnique<text::BitmapFont>();
    if (!font->loadFromFntText(fntContent, texture, texWidth, texHeight)) {
        return BitmapFontHandle();
    }
    return fonts_.add(std::move(font));
}

BitmapFontHandle ResourceManager::createLabelAtlasFont(TextureHandle texture,
                                                         u32 texWidth, u32 texHeight,
                                                         const std::string& chars,
                                                         u32 charWidth, u32 charHeight) {
    auto font = makeUnique<text::BitmapFont>();
    font->createLabelAtlas(texture, texWidth, texHeight, chars, charWidth, charHeight);
    return fonts_.add(std::move(font));
}

text::BitmapFont* ResourceManager::getBitmapFont(BitmapFontHandle handle) {
    return fonts_.get(handle);
}

const text::BitmapFont* ResourceManager::getBitmapFont(BitmapFontHandle handle) const {
    return fonts_.get(handle);
}

void ResourceManager::releaseBitmapFont(BitmapFontHandle handle) {
    if (handle.isValid()) {
        fonts_.release(handle.id());
    }
}

u32 ResourceManager::getBitmapFontRefCount(BitmapFontHandle handle) const {
    return fonts_.getRefCount(handle);
}

// =============================================================================
// Statistics
// =============================================================================

ResourceStats ResourceManager::getStats() const {
    stats_.shaderCount = shaders_.size();
    stats_.textureCount = textures_.size();
    stats_.vertexBufferCount = vertexBuffers_.size();
    stats_.indexBufferCount = indexBuffers_.size();
    stats_.textureBytes = textures_.residentBytes();
    stats_.textureBudget = textures_.budget();
    stats_.textureEvictableCount = textures_.evictableCount();
    stats_.retainedBytes = device_ ? device_->retainedBytes() : 0;
    return stats_;
}

void ResourceManager::resetCacheStats() {
    stats_.cacheHits = 0;
    stats_.cacheMisses = 0;
}

}  // namespace esengine::resource
