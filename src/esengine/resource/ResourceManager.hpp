// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ResourceManager.hpp
 * @brief   Creates, caches and releases GPU resources behind reference-counted handles.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "../core/Types.hpp"
#include "Handle.hpp"
#include "ResourcePool.hpp"
#include "TextureMetadata.hpp"
#include "../renderer/rhi/Shader.hpp"
#include "../renderer/rhi/Texture.hpp"
#include "../renderer/rhi/Buffer.hpp"
#include "Mesh.hpp"
#include "MeshArena.hpp"
#include "Environment.hpp"
#include "ProbeVolume.hpp"
#include "../text/BitmapFont.hpp"

#include <string>
#include <unordered_map>

namespace esengine { class GfxDevice; }

namespace esengine::resource {

enum class ShaderTargetLanguage : u8;  // ShaderParser.hpp

/**
 * @brief Who refills a resource's GPU content after a device loss.
 * @details Numbered for the host boundary, where a texture's creator states it:
 *          only the creator knows whether it can make the pixels again.
 */
enum class ResourceContent : u32 {
    Transient = 0,  ///< Rewritten by its owner before every use (a video frame).
    Retained = 1,   ///< The device keeps the bytes (a tile collection composed at load).
    Asset = 2,      ///< The asset layer loads it again from its path.
    Canvas = 3,     ///< Redrawn from the canvas it mirrors.
    Video = 4,      ///< Refilled by the next decoded frame.
    Mesh = 5,       ///< Geometry the asset layer replays (MeshRecovery::SourceReplayable).
    GlyphPage = 6,  ///< Repainted from the glyphs placed on it.
    AtlasPage = 7,  ///< A skeleton's atlas page, decoded again from its image.
    Composed = 8,   ///< Composed again by its creator from its sources (a terrain's layer arrays).
};

/** @brief The device's policy for a content code; unknown codes are Asset, the one that asks. */
GfxContent toGfxContent(ResourceContent content);

// =============================================================================
// Resource Manager Statistics
// =============================================================================

struct ResourceStats {
    usize shaderCount = 0;
    usize textureCount = 0;
    usize vertexBufferCount = 0;
    usize indexBufferCount = 0;
    usize cacheHits = 0;          ///< Since resetCacheStats()
    usize cacheMisses = 0;        ///< Since resetCacheStats()
    usize textureBytes = 0;       ///< Resident texture bytes (RGBA8 estimate unless the real size was given)
    usize textureBudget = 0;      ///< 0 = eviction off
    usize textureEvictableCount = 0;  ///< Cached refCount==0 textures awaiting revive or eviction
    usize retainedBytes = 0;      ///< CPU copies the device keeps to restore content after a loss
};

// =============================================================================
// ResourceManager Class
// =============================================================================

/**
 * @brief The GPU-resource factory: owns the device reference every resource is
 *        created through, and pools shaders, textures, buffers, meshes,
 *        environments, probe volumes and fonts by handle.
 */
class ResourceManager {
public:
    ResourceManager() = default;
    ~ResourceManager() = default;

    ResourceManager(const ResourceManager&) = delete;
    ResourceManager& operator=(const ResourceManager&) = delete;
    ResourceManager(ResourceManager&&) = default;
    ResourceManager& operator=(ResourceManager&&) = default;

    // =========================================================================
    // Lifecycle
    // =========================================================================

    void init(GfxDevice& device);

    /** Null before init(). For callers that must ask the backend what it supports. */
    GfxDevice* device() const { return device_; }

    void shutdown();

    bool isInitialized() const { return initialized_; }

    /** @brief Per-frame hook; its body is empty. */
    void update();

    // =========================================================================
    // Shader Resources
    // =========================================================================

    /**
     * @brief The language embedded pipelines must author their sources in: GLSL
     *        when the backend compiles it (the GL device), otherwise the backend's
     *        own (WGSL). Creation sites branch on this, which keeps plugins
     *        backend-agnostic.
     */
    GfxShaderLanguage preferredShaderLanguage() const;

    /**
     * @brief preferredShaderLanguage() as a ShaderParser target: creation sites parse
     *        one .esshader (its WGSL twin rides the same file) and assemble both
     *        stages for it, with no per-backend branches.
     */
    ShaderTargetLanguage preferredShaderTarget() const;

    /** @brief Whether a shader that is known to compile is made without waiting for it (the device's skip-what-is-not-ready policy is on). */
    bool deferLinks() const;

    /**
     * @param rewriteLoose Lift loose non-sampler uniforms into a std140 DrawParams
     *        block (renderer/DrawParams.hpp). Pass false for sources whose uniform
     *        blocks are already assembled (ShaderParser material output).
     */
    ShaderHandle createShader(const std::string& vertSrc, const std::string& fragSrc,
                              bool rewriteLoose = true,
                              GfxShaderLanguage language = GfxShaderLanguage::GLSL_ES300,
                              bool deferLink = false, bool linkOnDemand = false);
    ShaderHandle createShaderWithBindings(const std::string& vertSrc, const std::string& fragSrc,
                                           std::initializer_list<AttribBinding> bindings,
                                           GfxShaderLanguage language = GfxShaderLanguage::GLSL_ES300,
                                           bool deferLink = false);

    /** @brief Cached by the pair of paths. */
    ShaderHandle loadShader(const std::string& vertPath, const std::string& fragPath);

    Shader* getShader(ShaderHandle handle);

    const Shader* getShader(ShaderHandle handle) const;

    void releaseShader(ShaderHandle handle);

    /// One renderer owns shader-derived metadata. Notify after final pool retirement.
    using ShaderRetiredCallback = void (*)(void*, ShaderHandle);
    void setShaderRetiredCallback(void* owner, ShaderRetiredCallback callback) {
        shaderRetiredOwner_ = owner; shaderRetiredCallback_ = callback;
    }
    void clearShaderRetiredCallback(void* owner) {
        if (shaderRetiredOwner_ == owner) { shaderRetiredOwner_ = nullptr; shaderRetiredCallback_ = nullptr; }
    }

    u32 getShaderRefCount(ShaderHandle handle) const;

    // =========================================================================
    // Texture Resources
    // =========================================================================

    TextureHandle createTexture(ResourceContent content, const TextureSpecification& spec);

    TextureHandle createTexture(ResourceContent content, u32 width, u32 height, ConstSpan<u8> pixels,
                                 TextureFormat format, bool flipY = false);

    /**
     * @brief Creates a 2D texture array from `spec.layers` same-size RGBA8 (or SRGB8A8) layers.
     * @param pixels The layers back to back, layer 0 first; exactly
     *        `spec.width * spec.height * 4 * spec.layers` bytes, or nothing is made.
     */
    TextureHandle createTextureArray(ResourceContent content, const TextureSpecification& spec,
                                     ConstSpan<u8> pixels);

    /**
     * @brief Creates a block-compressed texture (KTX2 → ETC2/ASTC/BC); its residency
     *        cost is the real compressed size.
     * @param data All @p mipLevels concatenated (level 0 first, block-aligned).
     */
    TextureHandle createCompressedTexture(ResourceContent content, u32 width, u32 height,
                                          GfxCompressedFormat format, ConstSpan<u8> data,
                                          u32 mipLevels = 1);

    /** @brief Cached by path. */
    TextureHandle loadTexture(const std::string& path);

    Texture* getTexture(TextureHandle handle);

    const Texture* getTexture(TextureHandle handle) const;

    void releaseTexture(TextureHandle handle);

    u32 getTextureRefCount(TextureHandle handle) const;

    /**
     * @brief Registers an externally created GL texture.
     * @param bytes Real GPU size for the eviction budget; 0 estimates RGBA8. Compressed
     *              uploads pass their block size, 4-8x smaller, or they would waste
     *              most of the budget.
     */
    TextureHandle registerExternalTexture(ResourceContent content, u32 glTextureId, u32 width, u32 height,
                                          usize bytes = 0);

    /**
     * @brief Names a texture the device holds for another owner (a render target's
     *        colour plane) by a resource handle, without taking it over.
     */
    TextureHandle wrapDeviceTexture(::esengine::TextureHandle texture, u32 width, u32 height);

    /** @brief Associates a path with a texture so loadTexture finds it. */
    void registerTextureWithPath(TextureHandle handle, const std::string& path);

    // =========================================================================
    // Device Loss
    // =========================================================================

    /**
     * @brief Moves a freshly loaded texture's pixels behind an owed handle.
     * @details How the asset layer pays: it loads the texture the ordinary way and
     *          hands the result over, which leaves @p source empty for its release.
     * @return False if either handle names no live texture.
     */
    bool adoptTextureContent(TextureHandle target, TextureHandle source);

    /** @brief Textures the device is waiting for content for, with who refills them. */
    struct OwedTexture {
        TextureHandle handle;
        ResourceContent content = ResourceContent::Asset;
    };
    std::vector<OwedTexture> texturesAwaitingReupload() const;

    /**
     * @brief Gives up on an owed texture's content: it keeps blank storage.
     * @details For content nothing can bring back; the caller says so in the log.
     */
    void forgoTextureContent(TextureHandle handle);

    /**
     * @brief Settles an owed texture whose provider wrote the pixels itself.
     * @details See GfxDevice::restoreContent — for a JS-side upload straight into
     *          the native texture, which the device cannot see.
     */
    void restoreTextureContent(TextureHandle handle);

    /** @brief The backend's own name for a texture's object, for a host that writes
     *         its pixels itself; 0 when there is none. See GfxDevice::nativeTextureName. */
    u32 textureNativeId(TextureHandle handle) const;

    const std::string& getTexturePath(TextureHandle handle) const;

    /** @brief Cached by GUID; @p path is loaded on a miss. */
    TextureHandle loadTextureByGUID(const std::string& guid, const std::string& path);

    /** @brief Invalid if the GUID is not loaded. */
    TextureHandle getTextureByGUID(const std::string& guid) const;

    void releaseTextureByGUID(const std::string& guid);

    /**
     * @brief Sets the texture pool's resident-byte budget (0 = no eviction).
     *        Over budget, refCount==0 textures are evicted oldest-first.
     */
    void setTextureBudget(usize bytes);

    /** @brief See GfxDevice::setRetainedBudget. */
    void setRetainedBudget(usize bytes);

    /**
     * @brief Reuses a cached texture by its build path: returns its handle with an
     *        added reference (reviving an evictable one), or an invalid handle if
     *        none is cached.
     */
    TextureHandle acquireTextureByPath(const std::string& path);

    /**
     * @brief For hot reload: the next acquireTextureByPath for @p path misses, so stale
     *        bytes are never revived; an evictable entry under it is freed now.
     * @return True if the path was registered
     */
    bool invalidateTexturePath(const std::string& path);

    /**
     * @brief Frees every evictable cached texture now (memory pressure).
     *        Held textures and the budget are untouched.
     * @return Number of textures freed
     */
    usize trimTextureCache();

    // =========================================================================
    // Texture Metadata
    // =========================================================================

    void setTextureMetadata(TextureHandle handle, const TextureMetadata& metadata);

    /** @brief Null if none is set. */
    const TextureMetadata* getTextureMetadata(TextureHandle handle) const;

    bool hasTextureMetadata(TextureHandle handle) const;

    void removeTextureMetadata(TextureHandle handle);

    // =========================================================================
    // Vertex Buffer Resources
    // =========================================================================

    template<typename T>
    VertexBufferHandle createVertexBuffer(GfxContent content, ConstSpan<T> data);

    /** @brief A dynamic vertex buffer of @p sizeBytes. */
    VertexBufferHandle createVertexBuffer(GfxContent content, u32 sizeBytes);

    /**
     * @brief Gives a realized mesh its cluster hierarchy, which a view then draws it through.
     * @return False, and the mesh stays one drawn whole, when the handle names no mesh or the hierarchy names an index
     *         run or a vertex the mesh does not have.
     */
    bool setMeshClusters(MeshHandle target, lod::ClusterHierarchy hierarchy);

    /**
     * @brief Gives a realized skinned mesh the chunks it is drawn in (Mesh::skinChunks).
     * @return False, and the mesh is drawn as before, when the handle names no skinned mesh or the chunks do not tile its
     *         indices in order, name more bones than one draw carries, or name a joint it has no bind matrix for.
     */
    bool setMeshSkinChunks(MeshHandle target, std::vector<MeshSkinChunk> chunks, std::vector<u16> bones);

    /**
     * @brief Uploads geometry that stays on the GPU, unlike the frame's transient pool
     *        the CPU rewrites each frame. Every caller is a mesh producer and owes a row
     *        in tools/meshProducers.mjs saying how its handles come back after a device
     *        loss; check-mesh-provenance keeps that census closed in both directions.
     * @return Invalid on failure.
     */
    MeshHandle createMesh(ConstSpan<u8> vertexBytes, ConstSpan<u32> indices,
                          ConstSpan<GfxVertexAttribute> channels, u32 vertexStride,
                          const glm::vec3& localMin, const glm::vec3& localMax,
                          MeshRecovery recovery, ConstSpan<f32> inverseBind = {},
                          const MeshMorphSource& morph = {});

    /**
     * @brief A mesh of another mesh's vertices and triangles of its own (Mesh::borrowsFrom).
     *
     * @details Only the indices are uploaded; they are kept so they can be rebased when the source is realized again.
     *          Released with releaseMesh; releasing the source first leaves it drawing nothing.
     * @return Invalid when the source names no live mesh of its own vertices, or an index names a vertex it does not have.
     */
    MeshHandle createMesh(MeshHandle source, ConstSpan<u32> indices, MeshRecovery recovery);

    /**
     * @brief Puts new geometry behind an EXISTING mesh handle: same identity, a fresh
     *        realization, so components holding the handle keep it. Refuses a host-only
     *        mesh; clears the debt only on success.
     * @return False if the handle names no live mesh, is not replayable, or the
     *         geometry could not be rebuilt.
     */
    bool rematerializeMesh(MeshHandle target, ConstSpan<u8> vertexBytes, ConstSpan<u32> indices,
                           ConstSpan<GfxVertexAttribute> channels, u32 vertexStride,
                           const glm::vec3& localMin, const glm::vec3& localMax,
                           ConstSpan<f32> inverseBind = {}, const MeshMorphSource& morph = {});

    /**
     * @brief Whether meshes realized FROM NOW ON also get an edge buffer.
     * @details Diagnostic geometry for a wireframe view, off by default because it is a
     *          second index buffer per mesh. Set before the assets load: a mesh realized
     *          earlier has no edges, and a view that wants them draws it filled.
     */
    void setMeshEdgeBuffers(bool enabled) { meshEdges_ = enabled; }
    bool meshEdgeBuffers() const { return meshEdges_; }

    Mesh* getMesh(MeshHandle handle);
    const Mesh* getMesh(MeshHandle handle) const;

    /** @brief Releases a mesh and the buffers it owns. */
    void releaseMesh(MeshHandle handle);

    /**
     * @brief Changes whenever any mesh is realized (each takes a new Mesh::revision) or released: while it holds, every mesh a
     *        reader looked at is the one it was.
     */
    u64 meshesRevision() const { return meshes_revision_; }
    /** @brief Changes whenever a texture's metadata is set or dropped. */
    u64 textureMetadataRevision() const { return texture_metadata_revision_; }

    /**
     * @brief Replayable meshes whose geometry the device is still waiting for.
     * @details Read off the device's ledger, so the list empties exactly when a
     *          rematerialization has put the geometry back.
     */
    std::vector<MeshHandle> meshesAwaitingRematerialization() const;

    struct MeshRealization {
        u32 handle = 0;
        bool realized = false;
    };

    /** @brief Every live mesh and whether its geometry is on the device, for a recovery criterion. */
    std::vector<MeshRealization> meshRealizations();

    // =========================================================================
    // Environment Resources
    // =========================================================================

    /**
     * @param irradiance Nine RGB spherical-harmonic coefficients.
     * @param specular The prefiltered octahedral atlas; invalid leaves the environment diffuse-only.
     * @return Invalid when the coefficients are not nine.
     */
    EnvironmentHandle createEnvironment(ConstSpan<f32> irradiance, TextureHandle specular,
                                        f32 faceSize, u32 mipCount, f32 maxRange,
                                        u32 columns = 1);

    Environment* getEnvironment(EnvironmentHandle handle);
    const Environment* getEnvironment(EnvironmentHandle handle) const;

    /** @brief The atlas is an ordinary texture asset with its own lifetime, so it is NOT released here. */
    void releaseEnvironment(EnvironmentHandle handle);

    /** @param irradiance Nine RGB coefficients per probe, x fastest then y then z. */
    ProbeVolumeHandle createProbeVolume(const glm::ivec3& resolution, ConstSpan<f32> irradiance);

    /**
     * @brief Registers a SPARSE grid: bricks at their own spacing (see ProbeVolume).
     * @param resolution The finest grid's probes along x, y and z.
     * @param bricks Four ints a brick: its first finest-brick cell x, y, z and its span in those cells.
     * @param irradiance Nine RGB coefficients per probe, ProbeVolume::kBrickProbes probes a brick, brick after brick.
     */
    ProbeVolumeHandle createProbeVolumeBricks(const glm::ivec3& resolution, ConstSpan<i32> bricks,
                                              ConstSpan<f32> irradiance);

    ProbeVolume* getProbeVolume(ProbeVolumeHandle handle);
    const ProbeVolume* getProbeVolume(ProbeVolumeHandle handle) const;

    void releaseProbeVolume(ProbeVolumeHandle handle);

    VertexBuffer* getVertexBuffer(VertexBufferHandle handle);

    const VertexBuffer* getVertexBuffer(VertexBufferHandle handle) const;

    void releaseVertexBuffer(VertexBufferHandle handle);

    // =========================================================================
    // Index Buffer Resources
    // =========================================================================

    IndexBufferHandle createIndexBuffer(GfxContent content, ConstSpan<u32> indices);

    IndexBufferHandle createIndexBuffer(GfxContent content, ConstSpan<u16> indices);

    IndexBuffer* getIndexBuffer(IndexBufferHandle handle);

    const IndexBuffer* getIndexBuffer(IndexBufferHandle handle) const;

    void releaseIndexBuffer(IndexBufferHandle handle);

    // =========================================================================
    // Bitmap Font Resources
    // =========================================================================

    BitmapFontHandle loadBitmapFont(const std::string& fntPath);

    BitmapFontHandle createBitmapFont(const std::string& fntContent,
                                       TextureHandle texture,
                                       u32 texWidth, u32 texHeight);

    BitmapFontHandle createLabelAtlasFont(TextureHandle texture,
                                           u32 texWidth, u32 texHeight,
                                           const std::string& chars,
                                           u32 charWidth, u32 charHeight);

    text::BitmapFont* getBitmapFont(BitmapFontHandle handle);
    const text::BitmapFont* getBitmapFont(BitmapFontHandle handle) const;
    void releaseBitmapFont(BitmapFontHandle handle);

    u32 getBitmapFontRefCount(BitmapFontHandle handle) const;

    // =========================================================================
    // Statistics
    // =========================================================================

    ResourceStats getStats() const;

    void resetCacheStats();

private:
    void* shaderRetiredOwner_ = nullptr;
    ShaderRetiredCallback shaderRetiredCallback_ = nullptr;
    ResourcePool<Shader> shaders_;
    ResourcePool<Texture> textures_;
    ResourcePool<VertexBuffer> vertexBuffers_;
    ResourcePool<IndexBuffer> indexBuffers_;
    bool meshEdges_ = false;
    ResourcePool<Mesh> meshes_;
    MeshArena meshArena_;
    u64 meshes_revision_ = 0;
    u64 texture_metadata_revision_ = 0;
    /** Points a borrowing mesh at its source's buffers as they stand, its indices numbered from the source's first vertex. */
    bool followSource(Mesh& mesh, const Mesh& source);
    /** Every mesh that borrows `source`'s vertices, made to follow it after it was realized again or, released, to draw nothing. */
    void refreshBorrowers(MeshHandle source, bool released);
    /** Gives back what a mesh's geometry holds, its own buffers and layout or its place in a page; the edges are apart. */
    void releaseMeshGeometry(VertexBufferHandle vertices, IndexBufferHandle indices, VertexLayoutHandle layout,
                             u32 arenaPage, u32 arenaFirstVertex, u32 vertexCount, u32 firstIndex, u32 indexCount);

public:
    /** The shared mesh pages standing and the bytes they hold, for a profiler. */
    u32 meshPageCount() const { return meshArena_.pageCount(); }
    u64 meshPageBytes() const { return meshArena_.pageBytes(); }

private:
    ResourcePool<Environment> environments_;
    ResourcePool<ProbeVolume> probeVolumes_;
    ResourcePool<text::BitmapFont> fonts_;
    /** Builds the buffers and layout one mesh is drawn from, replacing whatever it had. The mint and the rebuild
     *  share it so they cannot describe the same geometry differently. Leaves the mesh untouched when it fails. */
    bool realizeMesh(Mesh& mesh, ConstSpan<u8> vertexBytes, ConstSpan<u32> indices,
                     ConstSpan<GfxVertexAttribute> channels, u32 vertexStride,
                     const glm::vec3& localMin, const glm::vec3& localMax,
                     ConstSpan<f32> inverseBind, const MeshMorphSource& morph);
    /** The deltas as a texture the vertex stage fetches from, or an invalid
     *  handle where they do not fit one — see realizeMesh for what that means. */
    esengine::TextureHandle createMorphTexture(GfxContent content, const MeshMorphSource& morph,
                                               u32 vertexCount);

    std::unordered_map<std::string, TextureHandle> guidToTexture_;
    std::unordered_map<TextureHandle::IdType, TextureMetadata> textureMetadata_;
    mutable ResourceStats stats_;
    GfxDevice* device_ = nullptr;
    bool initialized_ = false;
};

// =============================================================================
// Template Implementations
// =============================================================================

template<typename T>
VertexBufferHandle ResourceManager::createVertexBuffer(GfxContent content, ConstSpan<T> data) {
    auto buffer = VertexBuffer::create(*device_, content, data);
    if (!buffer) return VertexBufferHandle();
    return vertexBuffers_.add(std::move(buffer));
}

}  // namespace esengine::resource
