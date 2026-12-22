// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../../core/Types.hpp"
#include "../../math/Math.hpp"
#include "./GfxDevice.hpp"

#include <vector>
#include <array>
#include <span>
#include <utility>

namespace esengine {

// LayoutId / LAYOUT_COUNT now live in GfxEnums.hpp (a leaf header) so PipelineState can
// reference LayoutId without pulling in the GfxDevice include cycle.

/** Canonical two-triangle quad winding shared by batch geometry. */
inline constexpr u32 BATCH_QUAD_INDICES[6] = {0, 1, 2, 2, 3, 0};

class ResidentRecords;

/** One stream per vertex format: sharing a VBO would truncate another format's baseVertex. */
class TransientBufferPool {
public:
    explicit TransientBufferPool(GfxDevice& device);

    /// The device the pool's buffers live on, for a plugin that keeps geometry of its own on it.
    GfxDevice& device() { return device_; }

    /** Initialize layouts; stream storage is allocated on its first non-empty write. */
    void init(u32 initialVertexBytes = 2 * 1024 * 1024,
              u32 initialIndexCount = 256 * 1024);
    void shutdown();

    void beginFrame();

    /** @brief Trades what the two pools hold, buffers and staging both; they must share one device. */
    void swap(TransientBufferPool& other) noexcept {
        std::swap(streams_, other.streams_);
        std::swap(initial_vertex_bytes_, other.initial_vertex_bytes_);
        std::swap(initial_index_count_, other.initial_index_count_);
        std::swap(initialized_, other.initialized_);
    }

    u32 allocVertices(LayoutId layout, u32 byteSize);
    /// Append a writable mesh range and return its offset in the staging stream.
    /// The pointer is valid until staging grows or resets.
    u8* allocMeshRecords(u32 byteSize, u32& byteOffset);
    u32 allocIndices(LayoutId layout, u32 count);

    void writeVertices(LayoutId layout, u32 byteOffset, const void* data, u32 byteSize);
    void writeIndices(LayoutId layout, u32 indexOffset, const u32* data, u32 count);

    u32 appendVertices(LayoutId layout, const void* data, u32 byteSize);
    /// Mint a new identity whenever a cached block of mesh records is built or edited.
    static u64 newMeshRecordVersion();
    /// Append immutable records from the start of the block identified by @p version.
    u32 appendCachedMeshRecords(const u8* data, u32 byteSize, u64 version);
    /// Pack selected records of an immutable block in index-list order.
    u32 appendSelectedMeshRecords(const u8* data, std::span<const u32> indices, u64 version);
    /**
     * Set aside whole rows of the record texture for @p count records a compute kernel writes after upload(), and return the byte
     * offset of the first. Nothing is sent for them and nothing held on the CPU: they lie past the @p stagedAfter bytes the frame
     * has yet to stage. One region a frame.
     */
    u32 reserveGpuMeshRecords(u32 count, u32 stagedAfter);
    /** After upload(): whether this frame's region still holds what a kernel wrote in it before, no row of it since staged over. */
    bool gpuMeshRecordsKept() const { return stream(LayoutId::MeshInstance).gpu_kept; }
    u32 appendIndices(LayoutId layout, const u32* data, u32 count);
    /** Append consecutive four-vertex quads, reusing the canonical index prefix when aligned. */
    u32 appendQuadIndices(LayoutId layout, u32 baseVertex, u32 quadCount);
    /** Copy a valid written range to the stream tail; false leaves the stream unchanged. */
    bool copyIndexRange(LayoutId layout, u32 offset, u32 count, u32& copiedAt);

    /** The records kept between frames that draws of this pool's lists may name instead of the pool's own; null for none. */
    void setResident(ResidentRecords* records) { resident_ = records; }
    ResidentRecords* resident() const { return resident_; }

    /** Upload non-empty vertex streams and index ranges that are not yet resident, and the kept records with them.
     *  When @p meshStagingSealed is true, no previously returned writable mesh
     *  staging pointers may be used after this call. Read access is unchanged.
     */
    void upload(bool meshStagingSealed = false);

    /** Bind this stream's vertex + index buffers for the next draw. */
    void bindLayout(LayoutId layout);

    /**
     * Bind an instanced stream with its per-instance buffer rebased to @p instanceByteOffset.
     * GLES3 has no baseInstance, so each emitter's instanced draw rebases the instance
     * slot here before drawElementsInstanced. The static quad slot is untouched.
     */
    void bindInstanceLayout(LayoutId layout, u32 instanceByteOffset);
    /** The same layout with the per-instance slot taken from @p instances whole — records a compute kernel wrote. */
    void bindInstanceBuffer(LayoutId layout, BufferHandle instances);
    /** Creates a stream's static buffers (a particle's quad and indices) without writing to it: a draw whose records
     *  live elsewhere still needs them, and nothing else would ask. */
    void reserveStream(LayoutId layout) { ensureStorage(layout); }

    /** The device vertex layout a pipeline drawing this stream must reference. */
    VertexLayoutHandle layoutHandle(LayoutId layout) const;

    /** Byte stride of this stream's writable vertex slot (the per-instance slot for
     *  ParticleInstance) — the single source for baseVertex math, so submission code
     *  never hardcodes a sizeof that could drift from the device layout. */
    u32 vertexStride(LayoutId layout) const;

    /** Direct write-through pointer into a layout's staging, for hot paths
     *  that want to format vertices in place after `allocVertices`. */
    u8* vertexData(LayoutId layout);
    const u8* vertexData(LayoutId layout) const;
    /// Writable range of allocated mesh records, valid until staging grows or resets.
    u8* meshRecordData(u32 byteOffset, u32 byteSize);
    u32 vertexBytesUsed(LayoutId layout) const;
    u32 indicesUsed(LayoutId layout) const;
    const u32* indexData(LayoutId layout) const;
    BufferHandle vertexBuffer(LayoutId layout) const;
    BufferHandle indexBuffer(LayoutId layout) const;

    /** @brief The frame's per-object records. Invalid until a frame writes some. */
    TextureHandle instanceTexture() const { return stream(LayoutId::MeshInstance).texture; }

private:
    struct MeshRowKey {
        u64 version = 0;
        u32 sourceOffset = 0;
        bool operator==(const MeshRowKey&) const = default;
    };
    struct SelectedMeshRow {
        u64 sourceVersion = 0;
        u64 packedVersion = 0;
    };
    struct Stream {
        BufferHandle vbo = BufferHandle::Invalid;  // for ParticleInstance: the per-instance (streamed) buffer
        BufferHandle ebo = BufferHandle::Invalid;
        VertexLayoutHandle layout = VertexLayoutHandle::Invalid;
        BufferHandle quad_vbo = BufferHandle::Invalid;  // ParticleInstance only: static unit-quad geometry (slot 0)
        /// MeshInstance only: the frame's records live in a texture, because a
        /// vertex attribute can only be read at the instance the hardware is on
        /// and a record has to be reachable by index.
        TextureHandle texture = TextureHandle::Invalid;
        u32 texture_rows = 0;  ///< Rows the texture currently holds.
        std::vector<u8> texture_mirror;
        u32 mirror_rows = 0;
        Stamp mirror_on;  ///< the device the texture holds the mirror's rows on
        bool mirror_in_staging = false;  ///< The uploaded active rows still live in vertex_staging.
        std::vector<MeshRowKey> staged_keys;
        std::vector<MeshRowKey> mirror_keys;
        /// The staged rows a kernel writes, [x, y), and which of the texture's rows a kernel wrote last: the mirror does not hold those.
        glm::uvec2 gpu_rows{0u};
        std::vector<u8> gpu_written;
        bool gpu_kept = false;
        std::vector<SelectedMeshRow> selected_rows;
        std::vector<u32> selected_indices;
        bool can_reuse_rows = true;
        std::vector<u8> vertex_staging;
        std::vector<u32> index_staging;  // 32-bit indices: a single Batch stream can exceed 65535 vertices
        u32 vertex_stride = 0;
        u32 vertex_write_pos = 0;
        u32 index_write_pos = 0;
        u32 quad_index_prefix = 0;      ///< Staging indices that follow the four-vertex pattern from zero.
        u32 uploaded_index_prefix = 0;  ///< Staging indices also resident in the EBO.
        Stamp index_on;  ///< the device the EBO holds the uploaded prefix on
        u32 vbo_capacity = 0;
        u32 ebo_capacity = 0;
    };

    void setupStream(LayoutId layout);
    void ensureStorage(LayoutId layout);
    u32 reserveVertexBytes(Stream& s, u32 byteSize);
    void uploadInstanceRows(Stream& s, u32& grows, u32& writes, bool meshStagingSealed);
    static void rememberInstanceKeys(Stream& s, u32 rows);
    static void rememberGpuRows(Stream& s, u32 rows);
    static void preserveInstanceMirror(Stream& s);
    static void invalidateMeshRows(Stream& s, u32 byteOffset, u32 byteSize);
    static void invalidateIndices(Stream& s, u32 from);
    static constexpr u32 instanceRowBytes() { return MESH_INSTANCE_TEXTURE_WIDTH * 16; }
    void growVertexStaging(Stream& s, u32 requiredBytes);
    void growIndexStaging(Stream& s, u32 requiredCount);

    Stream& stream(LayoutId layout);
    const Stream& stream(LayoutId layout) const;

    GfxDevice& device_;
    std::array<Stream, LAYOUT_COUNT> streams_{};
    u32 initial_vertex_bytes_ = 0;
    u32 initial_index_count_ = 0;
    bool initialized_ = false;
    ResidentRecords* resident_ = nullptr;
};

}  // namespace esengine
