// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "./TransientBufferPool.hpp"
#include "./ParticleInstanceData.hpp"
#include "../../core/Log.hpp"
#include "../../core/FrameProfiler.hpp"

#include <cstring>
#include <algorithm>
#include <atomic>
#if defined(__wasm_simd128__)
#include <wasm_simd128.h>
#endif

namespace esengine {

TransientBufferPool::TransientBufferPool(GfxDevice& device)
    : device_(device) {
}

void TransientBufferPool::init(u32 initialVertexBytes, u32 initialIndexCount) {
    if (initialized_) return;
    initial_vertex_bytes_ = initialVertexBytes;
    initial_index_count_ = initialIndexCount;

    for (auto layout : {LayoutId::Batch, LayoutId::ParticleInstance, LayoutId::Shape,
                        LayoutId::Sky,
                        LayoutId::MeshInstance}) {
        setupStream(layout);
    }

    initialized_ = true;
}

void TransientBufferPool::shutdown() {
    if (!initialized_) return;

    for (auto& s : streams_) {
        if (s.layout != VertexLayoutHandle::Invalid) {
            device_.deleteVertexLayout(s.layout);
            s.layout = VertexLayoutHandle::Invalid;
        }
        if (s.vbo != BufferHandle::Invalid) { device_.deleteBuffer(s.vbo); s.vbo = BufferHandle::Invalid; }
        if (s.ebo != BufferHandle::Invalid) { device_.deleteBuffer(s.ebo); s.ebo = BufferHandle::Invalid; }
        if (s.quad_vbo != BufferHandle::Invalid) { device_.deleteBuffer(s.quad_vbo); s.quad_vbo = BufferHandle::Invalid; }
        if (s.texture != TextureHandle::Invalid) {
            device_.deleteTexture(s.texture);
            s.texture = TextureHandle::Invalid;
        }
        s.texture_rows = 0;
        s.mirror_in_staging = false;
        s.staged_keys.clear();
        s.mirror_keys.clear();
        s.selected_rows.clear();
        s.selected_indices.clear();
        s.can_reuse_rows = true;
        s.vertex_staging.clear();
        s.index_staging.clear();
        s.vertex_write_pos = 0;
        s.index_write_pos = 0;
        s.quad_index_prefix = 0;
        s.uploaded_index_prefix = 0;
        s.index_on.clear();
        s.vbo_capacity = 0;
        s.ebo_capacity = 0;
    }
    initialized_ = false;
}

void TransientBufferPool::beginFrame() {
    Stream& mesh = stream(LayoutId::MeshInstance);
    if (mesh.mirror_in_staging) {
        // The previous staging is already the GPU snapshot. Use the older
        // allocation for new records, with the keys that describe its bytes.
        mesh.vertex_staging.swap(mesh.texture_mirror);
        mesh.staged_keys.swap(mesh.mirror_keys);
        mesh.mirror_in_staging = false;
    }
    mesh.can_reuse_rows = true;
    mesh.gpu_rows = glm::uvec2(0u);
    for (auto& s : streams_) {
        s.vertex_write_pos = 0;
        s.index_write_pos = 0;
    }
}

TransientBufferPool::Stream& TransientBufferPool::stream(LayoutId layout) {
    return streams_[static_cast<u32>(layout)];
}

const TransientBufferPool::Stream& TransientBufferPool::stream(LayoutId layout) const {
    return streams_[static_cast<u32>(layout)];
}

void TransientBufferPool::rememberInstanceKeys(Stream& s, u32 rows) {
    const usize count = std::min<usize>(rows, s.staged_keys.size());
    s.mirror_keys.assign(s.staged_keys.begin(), s.staged_keys.begin() + count);
}

void TransientBufferPool::rememberGpuRows(Stream& s, u32 rows) {
    if (s.gpu_rows.x == s.gpu_rows.y && s.gpu_written.empty()) return;
    s.gpu_written.resize(std::max<usize>({s.gpu_written.size(), rows, s.gpu_rows.y}), 0);
    s.gpu_kept = std::all_of(s.gpu_written.begin() + s.gpu_rows.x, s.gpu_written.begin() + s.gpu_rows.y, [](u8 written) { return written != 0; });
    // What is neither staged nor the kernel's this frame holds what it held.
    std::fill_n(s.gpu_written.begin(), rows, u8{0});
    std::fill(s.gpu_written.begin() + s.gpu_rows.x, s.gpu_written.begin() + s.gpu_rows.y, u8{1});
}

void TransientBufferPool::preserveInstanceMirror(Stream& s) {
    if (!s.mirror_in_staging) return;
    const usize bytes = static_cast<usize>(s.mirror_rows) * instanceRowBytes();
    std::memcpy(s.texture_mirror.data(), s.vertex_staging.data(), bytes);
    rememberInstanceKeys(s, s.mirror_rows);
    s.mirror_in_staging = false;
}

/** Upload whole rows. One record divides the row evenly, so no record straddles two rows. */
void TransientBufferPool::uploadInstanceRows(Stream& s, u32& grows, u32& writes, bool meshStagingSealed) {
    const u32 rowBytes = instanceRowBytes();
    const u32 rows = (s.vertex_write_pos + rowBytes - 1) / rowBytes;
    if (s.mirror_in_staging) {
        if (s.mirror_on.current() && device_.isDeviceUsable()) {
            if (FrameProfiler::get().enabled()) FrameProfiler::get().add("render.upload.recordRowsKept", rows);
            return;
        }
        s.mirror_in_staging = false;
        s.mirror_rows = 0;
    }
    if (static_cast<u64>(s.vertex_staging.size()) < static_cast<u64>(rows) * rowBytes) {
        s.vertex_staging.resize(static_cast<usize>(rows) * rowBytes);
    }
    if (const u32 tall = std::max(rows, s.gpu_rows.y); tall > s.texture_rows) {
        // Doubling, the way the staging grows: a workload creeping upward
        // otherwise reallocates a texture every frame.
        // The texture is created from the staging, so the staging is as tall as the texture, and neither is taller than a device guarantees.
        const u32 limit = MESH_INSTANCE_MAX_RECORDS * MESH_INSTANCE_TEXELS / MESH_INSTANCE_TEXTURE_WIDTH;
        const u32 want = std::min(std::max(tall, s.texture_rows * 2), std::max(tall, limit));
        // Rows of a kernel's have no bytes to be created from: the staged ones are sent below, as any other frame's are.
        const bool staged = s.gpu_rows.x == s.gpu_rows.y;
        if (staged && s.vertex_staging.size() < static_cast<usize>(want) * rowBytes) {
            s.vertex_staging.resize(static_cast<usize>(want) * rowBytes);
        }
        if (s.texture != TextureHandle::Invalid) device_.deleteTexture(s.texture);
        TextureDesc desc;
        desc.width = MESH_INSTANCE_TEXTURE_WIDTH;
        desc.height = want;
        desc.format = GfxPixelFormat::RGBA32F;
        // Fetched by index, never filtered: a value between two records belongs
        // to no object, and full floats are not filterable everywhere anyway.
        desc.minFilter = TextureFilter::Nearest;
        desc.magFilter = TextureFilter::Nearest;
        desc.wrapS = TextureWrap::ClampToEdge;
        desc.wrapT = TextureWrap::ClampToEdge;
        desc.mipmaps = false;
        desc.storage = device_.supportsCompute();
        s.texture = device_.createTexture(desc, GfxContent::transient(), staged ? s.vertex_staging.data() : nullptr);
        s.texture_rows = s.texture == TextureHandle::Invalid ? 0 : want;
        s.gpu_written.clear();
        ++grows;
        if (staged) {
            s.texture_mirror.assign(s.vertex_staging.begin(), s.vertex_staging.begin() + static_cast<std::ptrdiff_t>(static_cast<usize>(s.texture_rows) * rowBytes));
            s.mirror_rows = s.texture_rows;
            s.mirror_on.takeSource(device_.deviceSource());
            rememberInstanceKeys(s, rows);
            if (FrameProfiler::get().enabled()) FrameProfiler::get().add("render.upload.recordRows", rows);
            return;
        }
        if (s.texture_rows == 0) return;
        s.mirror_rows = 0;
        s.mirror_on.takeSource(device_.deviceSource());
    }
    if (!s.mirror_on.current()) {
        s.mirror_rows = 0;
        s.mirror_on.takeSource(device_.deviceSource());
    }
    if (const usize mirrored = static_cast<usize>(std::max(rows, s.mirror_rows)) * rowBytes; s.texture_mirror.size() < mirrored) {
        s.texture_mirror.resize(mirrored);
    }
    const u8* staged = s.vertex_staging.data();
    u8* held = s.texture_mirror.data();
    const auto gpuRow = [&](u32 row) { return row >= s.gpu_rows.x && row < s.gpu_rows.y; };
    const auto knownUnchanged = [&](u32 row) {
        if (gpuRow(row)) return true;
        if (row < s.gpu_written.size() && s.gpu_written[row]) return false;
        return row < s.mirror_rows && row < s.staged_keys.size() && row < s.mirror_keys.size()
            && s.staged_keys[row].version != 0 && s.staged_keys[row] == s.mirror_keys[row];
    };
    const auto differs = [&](u32 row) {
        if (gpuRow(row)) return false;
        if (row >= s.mirror_rows || (row < s.gpu_written.size() && s.gpu_written[row])) return true;
        if (knownUnchanged(row)) return false;
        const usize offset = static_cast<usize>(row) * rowBytes;
        const u8* a = staged + offset;
        const u8* b = held + offset;
#if defined(__wasm_simd128__)
        // WebAssembly's libc memcmp searches for the first differing byte.
        // Identical rows only need an equality check, so reduce 64 bytes at a time.
        constexpr usize chunkBytes = 64;
        static_assert(instanceRowBytes() % chunkBytes == 0);
        for (usize at = 0; at < rowBytes; at += chunkBytes) {
            const v128_t first = wasm_v128_xor(wasm_v128_load(a + at), wasm_v128_load(b + at));
            const v128_t second = wasm_v128_xor(wasm_v128_load(a + at + 16), wasm_v128_load(b + at + 16));
            const v128_t third = wasm_v128_xor(wasm_v128_load(a + at + 32), wasm_v128_load(b + at + 32));
            const v128_t fourth = wasm_v128_xor(wasm_v128_load(a + at + 48), wasm_v128_load(b + at + 48));
            if (wasm_v128_any_true(wasm_v128_or(wasm_v128_or(first, second), wasm_v128_or(third, fourth)))) return true;
        }
        return false;
#else
        return std::memcmp(a, b, rowBytes) != 0;
#endif
    };
    u32 first = 0;
    while (first < rows && !differs(first)) ++first;
    if (first == rows) {
        rememberInstanceKeys(s, rows);
        rememberGpuRows(s, rows);
        if (FrameProfiler::get().enabled()) FrameProfiler::get().add("render.upload.recordRowsKept", rows);
        return;
    }
    u32 last = rows - 1;
    while (last > first && !differs(last)) --last;
    const u32 inactiveRows = s.mirror_rows > rows ? s.mirror_rows - rows : 0;
    const bool reuseStaging = meshStagingSealed && first == 0 && last + 1 == rows
        && inactiveRows < rows && device_.isDeviceUsable();
    u32 uploadedRows = 0;
    const auto uploadBand = [&](u32 begin, u32 end) {
        const u32 length = end - begin + 1;
        const usize offset = static_cast<usize>(begin) * rowBytes;
        device_.updateTexture(s.texture, 0, static_cast<i32>(begin), MESH_INSTANCE_TEXTURE_WIDTH, length, staged + offset, false);
        if (!reuseStaging) std::memcpy(held + offset, staged + offset, static_cast<usize>(length) * rowBytes);
        uploadedRows += length;
        ++writes;
    };
    // Split only across rows whose identities prove they match the GPU. Searching
    // the interior by comparing bytes would read back the whole gap on the CPU.
    constexpr u32 minGapRows = 8;
    constexpr u32 maxBands = 4;
    u32 bandBegin = first;
    if (!s.mirror_keys.empty() && !s.staged_keys.empty() && last - first > minGapRows) {
        u32 previous = first;
        u32 bands = 1;
        for (u32 row = first + 1; row <= last && bands < maxBands; ++row) {
            if (row != last && knownUnchanged(row)) continue;
            if (row - previous > minGapRows) {
                uploadBand(bandBegin, previous);
                bandBegin = row;
                ++bands;
            }
            previous = row;
        }
    }
    uploadBand(bandBegin, last);
    if (reuseStaging) {
        if (inactiveRows) {
            // A later view can grow into these rows again. Carry their GPU
            // bytes into the snapshot before exchanging the buffers.
            const u32 offset = rows * rowBytes;
            const u32 bytes = inactiveRows * rowBytes;
            if (s.vertex_staging.size() < static_cast<usize>(offset) + bytes) s.vertex_staging.resize(static_cast<usize>(offset) + bytes);
            std::memcpy(s.vertex_staging.data() + offset, held + offset, bytes);
            invalidateMeshRows(s, offset, bytes);
        }
        s.mirror_rows = std::max(s.mirror_rows, rows);
        s.mirror_in_staging = true;
    } else {
        s.mirror_rows = std::max(s.mirror_rows, last + 1);
        rememberInstanceKeys(s, rows);
    }
    rememberGpuRows(s, rows);
    if (FrameProfiler::get().enabled()) {
        FrameProfiler::get().add("render.upload.recordRows", uploadedRows);
        FrameProfiler::get().add("render.upload.recordRowsKept", rows - uploadedRows);
    }
}

u32 TransientBufferPool::allocVertices(LayoutId layout, u32 byteSize) {
    Stream& s = stream(layout);
    if (layout == LayoutId::MeshInstance && s.mirror_in_staging) preserveInstanceMirror(s);
    if (byteSize) ensureStorage(layout);
    return reserveVertexBytes(s, byteSize);
}

u8* TransientBufferPool::allocMeshRecords(u32 byteSize, u32& byteOffset) {
    Stream& s = stream(LayoutId::MeshInstance);
    preserveInstanceMirror(s);
    byteOffset = reserveVertexBytes(s, byteSize);
    invalidateMeshRows(s, byteOffset, byteSize);
    return s.vertex_staging.data() + byteOffset;
}

u32 TransientBufferPool::reserveVertexBytes(Stream& s, u32 byteSize) {
    // More than was left for before a kernel's rows goes after them.
    if (s.gpu_rows.x != s.gpu_rows.y && s.vertex_write_pos <= s.gpu_rows.x * instanceRowBytes()
        && s.vertex_write_pos + byteSize > s.gpu_rows.x * instanceRowBytes()) {
        s.vertex_write_pos = s.gpu_rows.y * instanceRowBytes();
    }
    u32 offset = s.vertex_write_pos;
    u32 newPos = s.vertex_write_pos + byteSize;
    if (newPos > static_cast<u32>(s.vertex_staging.size())) {
        growVertexStaging(s, newPos);
    }
    s.vertex_write_pos = newPos;
    return offset;
}

u32 TransientBufferPool::allocIndices(LayoutId layout, u32 count) {
    Stream& s = stream(layout);
    if (count) ensureStorage(layout);
    u32 offset = s.index_write_pos;
    u32 newPos = s.index_write_pos + count;
    if (newPos > static_cast<u32>(s.index_staging.size())) {
        growIndexStaging(s, newPos);
    }
    s.index_write_pos = newPos;
    return offset;
}

void TransientBufferPool::writeVertices(LayoutId layout, u32 byteOffset, const void* data, u32 byteSize) {
    auto* dst = layout == LayoutId::MeshInstance ? meshRecordData(byteOffset, byteSize) : vertexData(layout) + byteOffset;
    std::memcpy(dst, data, byteSize);
}

void TransientBufferPool::writeIndices(LayoutId layout, u32 indexOffset, const u32* data, u32 count) {
    if (!count) return;
    auto& s = stream(layout);
    invalidateIndices(s, indexOffset);
    std::memcpy(s.index_staging.data() + indexOffset, data, count * sizeof(u32));
}

void TransientBufferPool::invalidateIndices(Stream& s, u32 from) {
    s.quad_index_prefix = std::min(s.quad_index_prefix, from / 6 * 6);
    s.uploaded_index_prefix = std::min(s.uploaded_index_prefix, from);
}

u32 TransientBufferPool::appendVertices(LayoutId layout, const void* data, u32 byteSize) {
    u32 offset = allocVertices(layout, byteSize);
    writeVertices(layout, offset, data, byteSize);
    return offset;
}

u64 TransientBufferPool::newMeshRecordVersion() {
    static std::atomic<u64> next{1};
    return next.fetch_add(1, std::memory_order_relaxed);
}

u32 TransientBufferPool::appendCachedMeshRecords(const u8* data, u32 byteSize, u64 version) {
    const u32 offset = allocVertices(LayoutId::MeshInstance, byteSize);
    if (byteSize == 0) return offset;
    Stream& s = stream(LayoutId::MeshInstance);
    const u32 rowBytes = instanceRowBytes();
    const u32 first = (offset + rowBytes - 1) / rowBytes;
    const u32 last = (offset + byteSize) / rowBytes;
    if (!s.can_reuse_rows || version == 0 || first >= last) {
        writeVertices(LayoutId::MeshInstance, offset, data, byteSize);
        return offset;
    }

    // Only complete rows can be attributed to this block. Its edges can share
    // rows with other geometry, so those bytes always go through ordinary staging.
    if (s.staged_keys.size() < last) s.staged_keys.resize(last);
    const auto copy = [&](u32 begin, u32 end) {
        if (begin < end) std::memcpy(s.vertex_staging.data() + begin, data + (begin - offset), end - begin);
    };
    const u32 fullBegin = first * rowBytes;
    const u32 fullEnd = last * rowBytes;
    if (fullBegin != offset) invalidateMeshRows(s, offset, fullBegin - offset);
    if (fullEnd != offset + byteSize) invalidateMeshRows(s, fullEnd, offset + byteSize - fullEnd);
    copy(offset, fullBegin);
    copy(fullEnd, offset + byteSize);
    u32 pending = fullBegin;
    for (u32 row = first; row < last; ++row) {
        const u32 start = row * rowBytes;
        const MeshRowKey key{version, start - offset};
        if (s.staged_keys[row] == key) {
            copy(pending, start);
            pending = start + rowBytes;
        } else {
            s.staged_keys[row] = key;
        }
    }
    copy(pending, fullEnd);
    return offset;
}

u32 TransientBufferPool::appendSelectedMeshRecords(const u8* data, std::span<const u32> indices, u64 version) {
    const u32 bytes = static_cast<u32>(indices.size()) * MESH_INSTANCE_STRIDE;
    const u32 offset = allocVertices(LayoutId::MeshInstance, bytes);
    if (indices.empty()) return offset;

    Stream& s = stream(LayoutId::MeshInstance);
    const auto copy = [&](u32 begin, u32 end) {
        u8* dst = s.vertex_staging.data() + begin;
        for (u32 j = (begin - offset) / MESH_INSTANCE_STRIDE; begin < end; begin += MESH_INSTANCE_STRIDE, ++j) {
            std::memcpy(dst, data + static_cast<usize>(indices[j]) * MESH_INSTANCE_STRIDE, MESH_INSTANCE_STRIDE);
            dst += MESH_INSTANCE_STRIDE;
        }
    };
    const u32 end = offset + bytes;
    constexpr u32 rowBytes = instanceRowBytes();
    constexpr u32 recordsPerRow = rowBytes / MESH_INSTANCE_STRIDE;
    const u32 firstRow = (offset + rowBytes - 1) / rowBytes;
    const u32 lastRow = end / rowBytes;
    if (!s.can_reuse_rows || !version || offset % MESH_INSTANCE_STRIDE || firstRow >= lastRow) {
        invalidateMeshRows(s, offset, bytes);
        copy(offset, end);
        return offset;
    }

    const u32 fullBegin = firstRow * rowBytes;
    const u32 fullEnd = lastRow * rowBytes;
    invalidateMeshRows(s, offset, fullBegin - offset);
    invalidateMeshRows(s, fullEnd, end - fullEnd);
    copy(offset, fullBegin);
    copy(fullEnd, end);

    if (s.staged_keys.size() < lastRow) s.staged_keys.resize(lastRow);
    if (s.selected_rows.size() < lastRow) {
        s.selected_rows.resize(lastRow);
        s.selected_indices.resize(static_cast<usize>(lastRow) * recordsPerRow);
    }
    constexpr usize indexBytes = recordsPerRow * sizeof(u32);
    for (u32 row = firstRow; row < lastRow; ++row) {
        const u32 start = row * rowBytes;
        const u32* picked = indices.data() + (start - offset) / MESH_INSTANCE_STRIDE;
        u32* previous = s.selected_indices.data() + static_cast<usize>(row) * recordsPerRow;
        auto& selected = s.selected_rows[row];
        // The same immutable source and exact ordered selection describe identical row bytes.
        if (selected.sourceVersion != version || std::memcmp(picked, previous, indexBytes) != 0) {
            std::memcpy(previous, picked, indexBytes);
            selected = {version, newMeshRecordVersion()};
        }
        const MeshRowKey key{selected.packedVersion, 0};
        if (s.staged_keys[row] == key) continue;
        copy(start, start + rowBytes);
        s.staged_keys[row] = key;
    }
    return offset;
}

u32 TransientBufferPool::reserveGpuMeshRecords(u32 count, u32 stagedAfter) {
    Stream& s = stream(LayoutId::MeshInstance);
    const u32 rowBytes = instanceRowBytes();
    // Whole rows, since a row is what an upload sends, and past what this frame still stages: a region among the staged rows would
    // have the CPU hold as many bytes for it. A row to spare, for a second list's entries.
    const u32 first = (s.vertex_write_pos + stagedAfter + rowBytes - 1) / rowBytes + 1;
    s.gpu_rows = {first, first + (count * MESH_INSTANCE_STRIDE + rowBytes - 1) / rowBytes};
    return first * rowBytes;
}

u32 TransientBufferPool::appendIndices(LayoutId layout, const u32* data, u32 count) {
    u32 offset = allocIndices(layout, count);
    writeIndices(layout, offset, data, count);
    return offset;
}

u32 TransientBufferPool::appendQuadIndices(LayoutId layout, u32 baseVertex, u32 quadCount) {
    const u32 offset = allocIndices(layout, quadCount * 6);
    auto& s = stream(layout);
    const u32 end = s.index_write_pos;
    const bool canonical = offset <= s.quad_index_prefix && offset % 6 == 0 && baseVertex == offset / 6 * 4;
    const u32 start = canonical ? s.quad_index_prefix : offset;
    if (start >= end) return offset;

    invalidateIndices(s, start);
    u32 base = baseVertex + (start - offset) / 6 * 4;
    for (u32 i = start; i < end; i += 6, base += 4) {
        for (u32 j = 0; j < 6; ++j) s.index_staging[i + j] = base + BATCH_QUAD_INDICES[j];
    }
    if (canonical) s.quad_index_prefix = end;
    return offset;
}

void TransientBufferPool::upload(bool meshStagingSealed) {
    // What the upload was ASKED to move, beside what it cost. A spike that tracks
    // bytes is workload; a spike at unchanged bytes is the allocation or driver
    // path, and one number cannot tell those apart.
    u32 streams = 0, vertexBytes = 0, indexBytes = 0, indexBytesSent = 0, grows = 0, writes = 0;
    const bool usable = device_.isDeviceUsable();
    // Growth goes through resizeBuffer, which keeps the handle stable, so per-draw
    // buffer bindings and the backend's cached vertex state stay valid.
    for (auto& s : streams_) {
        if (&s == &stream(LayoutId::MeshInstance)) {
            if (s.vertex_write_pos == 0) continue;
            ++streams;
            vertexBytes += s.vertex_write_pos;
            uploadInstanceRows(s, grows, writes, meshStagingSealed);
            continue;
        }
        if (s.vbo == BufferHandle::Invalid) continue;
        if (s.vertex_write_pos == 0 && s.index_write_pos == 0) continue;
        ++streams;
        vertexBytes += s.vertex_write_pos;
        indexBytes += s.index_write_pos * static_cast<u32>(sizeof(u32));

        // Grow to the STAGING capacity, which already doubles — not to what this
        // frame needed, which reallocates every frame for a workload creeping
        // upward (2.1MB, 2.2MB, 2.3MB). One growth rule, in growVertexStaging.
        if (s.vertex_write_pos > s.vbo_capacity) {
            s.vbo_capacity = static_cast<u32>(s.vertex_staging.size());
            device_.resizeBuffer(s.vbo, s.vbo_capacity, s.vertex_staging.data());
            ++grows;
        } else if (s.vertex_write_pos > 0) {
            device_.updateBuffer(s.vbo, 0, s.vertex_staging.data(), s.vertex_write_pos);
            ++writes;
        }

        if (!s.index_on.current() || !usable) s.uploaded_index_prefix = 0;
        u32 eboBytes = s.index_write_pos * sizeof(u32);
        u32 eboCapBytes = s.ebo_capacity * sizeof(u32);
        if (eboBytes > eboCapBytes) {
            s.ebo_capacity = static_cast<u32>(s.index_staging.size());
            device_.resizeBuffer(s.ebo, static_cast<u32>(s.ebo_capacity * sizeof(u32)),
                                 s.index_staging.data());
            indexBytesSent += static_cast<u32>(s.ebo_capacity * sizeof(u32));
            ++grows;
        } else if (s.index_write_pos > s.uploaded_index_prefix) {
            const u32 first = s.uploaded_index_prefix;
            const u32 bytes = (s.index_write_pos - first) * sizeof(u32);
            device_.updateBuffer(s.ebo, first * sizeof(u32), s.index_staging.data() + first, bytes);
            indexBytesSent += bytes;
            ++writes;
        }
        if (usable && s.ebo != BufferHandle::Invalid) {
            s.uploaded_index_prefix = std::max(s.uploaded_index_prefix, s.index_write_pos);
            s.index_on.takeSource(device_.deviceSource());
        }
    }
    ES_PROFILE_COUNTER("render.upload.streams", streams);
    ES_PROFILE_COUNTER("render.upload.vertexBytes", vertexBytes);
    ES_PROFILE_COUNTER("render.upload.indexBytes", indexBytes);
    ES_PROFILE_COUNTER("render.upload.indexBytesSent", indexBytesSent);
    ES_PROFILE_COUNTER("render.upload.grows", grows);
    ES_PROFILE_COUNTER("render.upload.writes", writes);
}

void TransientBufferPool::bindLayout(LayoutId layout) {
    const Stream& s = stream(layout);
    if (layout == LayoutId::ParticleInstance) {
        bindInstanceLayout(layout, 0);
        return;
    }
    device_.setVertexBuffer(0, s.vbo, 0);
    device_.setIndexBuffer(s.ebo);
}

void TransientBufferPool::bindInstanceLayout(LayoutId layout, u32 instanceByteOffset) {
    const Stream& s = stream(layout);
    device_.setVertexBuffer(0, s.quad_vbo, 0);
    device_.setVertexBuffer(1, s.vbo, instanceByteOffset);
    device_.setIndexBuffer(s.ebo);
}

void TransientBufferPool::bindInstanceBuffer(LayoutId layout, BufferHandle instances) {
    const Stream& s = stream(layout);
    device_.setVertexBuffer(0, s.quad_vbo, 0);
    device_.setVertexBuffer(1, instances, 0);
    device_.setIndexBuffer(s.ebo);
}

VertexLayoutHandle TransientBufferPool::layoutHandle(LayoutId layout) const {
    return stream(layout).layout;
}

u8* TransientBufferPool::vertexData(LayoutId layout) {
    Stream& s = stream(layout);
    if (layout == LayoutId::MeshInstance) {
        preserveInstanceMirror(s);
        s.staged_keys.clear();
        s.can_reuse_rows = false;
    }
    return s.vertex_staging.data();
}

const u8* TransientBufferPool::vertexData(LayoutId layout) const {
    return stream(layout).vertex_staging.data();
}

void TransientBufferPool::invalidateMeshRows(Stream& s, u32 byteOffset, u32 byteSize) {
    if (!byteSize || s.staged_keys.empty()) return;
    const usize begin = byteOffset / instanceRowBytes();
    const usize end = std::min<usize>((byteOffset + byteSize - 1) / instanceRowBytes() + 1, s.staged_keys.size());
    if (begin < end) std::fill(s.staged_keys.begin() + begin, s.staged_keys.begin() + end, MeshRowKey{});
}

u8* TransientBufferPool::meshRecordData(u32 byteOffset, u32 byteSize) {
    Stream& s = stream(LayoutId::MeshInstance);
    preserveInstanceMirror(s);
    invalidateMeshRows(s, byteOffset, byteSize);
    return s.vertex_staging.data() + byteOffset;
}

u32 TransientBufferPool::vertexBytesUsed(LayoutId layout) const {
    return stream(layout).vertex_write_pos;
}

u32 TransientBufferPool::indicesUsed(LayoutId layout) const {
    return stream(layout).index_write_pos;
}

const u32* TransientBufferPool::indexData(LayoutId layout) const {
    return stream(layout).index_staging.data();
}

bool TransientBufferPool::copyIndexRange(LayoutId layout, u32 offset, u32 count, u32& copiedAt) {
    auto& s = stream(layout);
    if (count == 0 || offset > s.index_write_pos || count > s.index_write_pos - offset
        || count > ~u32{0} - s.index_write_pos) return false;
    copiedAt = allocIndices(layout, count);
    // Allocation can grow the vector, and the appended range starts past the source.
    writeIndices(layout, copiedAt, s.index_staging.data() + offset, count);
    return true;
}

BufferHandle TransientBufferPool::vertexBuffer(LayoutId layout) const {
    return stream(layout).vbo;
}

BufferHandle TransientBufferPool::indexBuffer(LayoutId layout) const {
    return stream(layout).ebo;
}

u32 TransientBufferPool::vertexStride(LayoutId layout) const {
    return stream(layout).vertex_stride;
}

void TransientBufferPool::ensureStorage(LayoutId layout) {
    Stream& s = stream(layout);
    if (layout == LayoutId::MeshInstance || s.vbo != BufferHandle::Invalid) return;
    s.uploaded_index_prefix = 0;
    if (layout == LayoutId::ParticleInstance) {
        // Per-instance (per-particle) stream: dynamic, streamed each frame.
        s.vertex_staging.resize(initial_vertex_bytes_);
        s.vbo_capacity = initial_vertex_bytes_;
        s.vbo = device_.createBuffer({GfxBufferUsage::Vertex, s.vbo_capacity, /*dynamic=*/true},
                                     GfxContent::transient(), nullptr);

        // Static unit quad (pos + uv) and its 6 indices, uploaded once. UVs are laid out
        // so the instance shader's a_texCoord*uvScale+uvOffset reproduces the prior
        // per-corner particle UVs.
        struct QuadV { f32 px, py, u, v; };
        const QuadV quad[4] = {
            { -0.5f, -0.5f, 0.0f, 1.0f },
            {  0.5f, -0.5f, 1.0f, 1.0f },
            {  0.5f,  0.5f, 1.0f, 0.0f },
            { -0.5f,  0.5f, 0.0f, 0.0f },
        };
        const u32 quadIdx[6] = { 0, 1, 2, 2, 3, 0 };
        s.quad_vbo = device_.createBuffer(
            {GfxBufferUsage::Vertex, static_cast<u32>(sizeof(quad)), /*dynamic=*/false},
            GfxContent::retained(), quad);
        s.ebo = device_.createBuffer(
            {GfxBufferUsage::Index, static_cast<u32>(sizeof(quadIdx)), /*dynamic=*/false},
            GfxContent::retained(), quadIdx);

        return;
    }
    s.vertex_staging.resize(initial_vertex_bytes_);
    s.index_staging.resize(initial_index_count_);
    s.quad_index_prefix = std::min(s.quad_index_prefix, initial_index_count_ / 6 * 6);
    s.vbo_capacity = initial_vertex_bytes_;
    s.ebo_capacity = initial_index_count_;

    s.vbo = device_.createBuffer({GfxBufferUsage::Vertex, s.vbo_capacity, /*dynamic=*/true},
                                 GfxContent::transient(), nullptr);
    s.ebo = device_.createBuffer(
        {GfxBufferUsage::Index, static_cast<u32>(s.ebo_capacity * sizeof(u32)), /*dynamic=*/true},
        GfxContent::transient(), nullptr);
}

void TransientBufferPool::setupStream(LayoutId layout) {
    Stream& s = stream(layout);

    if (layout == LayoutId::MeshInstance) {
        // Only a stream, and not a vertex one: the frame's per-object records go
        // in a texture, so a shader can reach any record by index rather than only
        // the one the hardware happens to be on.
        s.vertex_stride = MESH_INSTANCE_STRIDE;
        s.texture_rows = 0;
        return;
    }

    if (layout == LayoutId::ParticleInstance) {
        // Slot 0: the static quad (per vertex). Slot 1: the instance stream (per instance),
        // rebased per draw in bindInstanceLayout.
        VertexLayoutDesc desc;
        desc.attributeCount = 8;
        desc.strides[0] = 16;
        desc.strides[1] = sizeof(ParticleInstanceData);
        desc.instanceStep[1] = true;
        desc.attributes[0] = {0, 2, GfxDataType::Float, false, 0, 0};
        desc.attributes[1] = {1, 2, GfxDataType::Float, false, 8, 0};
        // The instance position carries all three axes: a particle simulated in
        // depth and uploaded as a pair is drawn on the plane it left.
        desc.attributes[2] = {2, 3, GfxDataType::Float, false, offsetof(ParticleInstanceData, px), 1};
        desc.attributes[3] = {3, 2, GfxDataType::Float, false, offsetof(ParticleInstanceData, sx), 1};
        // The turn in its plane and how the plane is oriented (particle::renderAlignment), one vec2: no slot a mesh's own
        // channels may claim is spent on it.
        desc.attributes[4] = {4, 2, GfxDataType::Float, false, offsetof(ParticleInstanceData, rotation), 1};
        desc.attributes[5] = {5, 4, GfxDataType::UnsignedByte, true, offsetof(ParticleInstanceData, color), 1};
        desc.attributes[6] = {6, 4, GfxDataType::Float, false, offsetof(ParticleInstanceData, uvOffsetX), 1};
        desc.attributes[7] = {7, 4, GfxDataType::Float, false, offsetof(ParticleInstanceData, age), 1};
        s.vertex_stride = desc.strides[1];
        s.layout = device_.createVertexLayout(desc);
        return;
    }

    VertexLayoutDesc desc;
    switch (layout) {
        case LayoutId::Batch:
            // BatchVertex: pos(12) + color(4) + uv(8) + texIndex(4) + sdfBias(4)
            desc.attributeCount = 5;
            desc.strides[0] = 32;
            desc.attributes[0] = {0, 3, GfxDataType::Float, false, 0, 0};
            desc.attributes[1] = {1, 4, GfxDataType::UnsignedByte, true, 12, 0};
            desc.attributes[2] = {2, 2, GfxDataType::Float, false, 16, 0};
            desc.attributes[3] = {3, 1, GfxDataType::Float, false, 24, 0};
            desc.attributes[4] = {4, 1, GfxDataType::Float, false, 28, 0};
            break;
        case LayoutId::Shape:
            desc.attributeCount = 4;
            desc.strides[0] = 48;
            desc.attributes[0] = {0, 2, GfxDataType::Float, false, 0, 0};
            desc.attributes[1] = {1, 2, GfxDataType::Float, false, 8, 0};
            desc.attributes[2] = {2, 4, GfxDataType::Float, false, 16, 0};
            desc.attributes[3] = {3, 4, GfxDataType::Float, false, 32, 0};
            break;
        case LayoutId::Sky:
            // One vec3 and nothing else: a layout may not declare an attribute its
            // shader does not consume, which is why this is not the Batch one.
            desc.attributeCount = 1;
            desc.strides[0] = 12;
            desc.attributes[0] = {0, 3, GfxDataType::Float, false, 0, 0};
            break;
        default:
            break;
    }
    s.vertex_stride = desc.strides[0];
    s.layout = device_.createVertexLayout(desc);
}

void TransientBufferPool::growVertexStaging(Stream& s, u32 requiredBytes) {
    u32 newSize = static_cast<u32>(s.vertex_staging.size());
    if (newSize == 0) newSize = 1024;
    while (newSize < requiredBytes) {
        newSize = newSize * 2;
    }
    s.vertex_staging.resize(newSize);
    // Growing to fit a frame is what the pool is for, not a fault.
    ES_LOG_DEBUG("TransientBufferPool: vertex staging grown to {}KB", newSize / 1024);
}

void TransientBufferPool::growIndexStaging(Stream& s, u32 requiredCount) {
    u32 newSize = static_cast<u32>(s.index_staging.size());
    if (newSize == 0) newSize = 1024;
    while (newSize < requiredCount) {
        newSize = newSize * 2;
    }
    s.index_staging.resize(newSize);
    ES_LOG_DEBUG("TransientBufferPool: index staging grown to {} indices", newSize);
}

}  // namespace esengine
