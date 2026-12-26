// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    GfxResourceRegistry.hpp
 * @brief   Every GPU object's description, to rebuild after loss. Handles are never reused.
 */
#pragma once

#include "./GfxContent.hpp"
#include "../../core/Revision.hpp"
#include "../../core/Hash.hpp"
#include "../../core/Types.hpp"
#include "./GfxEnums.hpp"
#include "./PipelineState.hpp"

#include <optional>
#include <unordered_map>
#include <functional>
#include <string>
#include <utility>
#include <vector>

namespace esengine {

/** @brief The last value a program was given for one uniform, replayed after a relink. */
struct GfxUniformValue {
    enum class Type : u8 { None, Int, Float, Vec2, Vec3, Vec4, Mat3, Mat4 };
    Type type = Type::None;
    i32 i = 0;
    f32 f[16] = {};
};

struct GfxBufferRecord {
    GfxBufferRecord(const BufferDesc& d, GfxContent c) : desc(d), content(c) {}

    BufferDesc desc;
    GfxContent content;
    /// Retained content, or the initial bytes of a buffer created while the device was lost.
    std::vector<u8> bytes;
    bool realized = false;
    bool owed = false;
};

struct GfxTextureRecord {
    GfxTextureRecord(const TextureDesc& d, GfxContent c) : desc(d), content(c) {}

    TextureDesc desc;
    GfxContent content;
    /// Retained level-0 pixels in upload order (rows as GL stores them), or the
    /// initial pixels of a texture created while the device was lost.
    std::vector<u8> bytes;
    bool compressed = false;
    GfxCompressedFormat compressedFormat = GfxCompressedFormat::ETC2_RGBA8;
    u32 mipLevels = 1;
    bool realized = false;
    bool owed = false;
    /// Changes whenever the device is given its content (made, updated, restored, adopted) or its sampling: see
    /// core/Revision.hpp and GfxDevice::textureRevision. Not when the GPU writes it (a render target, a storage texture) or
    /// a host swaps what an imported texture shows: those are not uploads this device sees.
    u64 revision = nextRevision();
    bool externallyWritable = false;  ///< Attached for rendering or backed by a host texture.
};

struct GfxProgramRecord {
    GfxShaderLanguage language = GfxShaderLanguage::GLSL_ES300;
    std::string vertex;
    std::string fragment;
    std::vector<std::pair<u32, std::string>> attribBindings;
    /// A location handed out is an index here; the backend's own is resolved per generation.
    std::vector<std::string> uniformNames;
    std::vector<GfxUniformValue> uniformValues;
    std::optional<u32> samplerUnits;
    std::vector<std::string> blockNames;
    /// Binding point per block name, or GFX_UNBOUND_BLOCK.
    std::vector<u32> blockBindings;
    /// Its picture moves with no write: see ShaderClock.hpp.
    bool readsClock = false;
    bool realized = false;
    bool linkOnDemand = false;
    bool stateOwed = false;
    /// What the owner of a program created with GfxShaderSource::deferLink does once it has linked (the block bindings, the pinned samplers). Run once.
    std::function<void()> onLinked;
};

inline constexpr u32 GFX_UNBOUND_BLOCK = 0xFFFFFFFFu;

struct GfxComputeRecord {
    std::string source;
    std::string entry;
    bool realized = false;
};

struct GfxFramebufferRecord {
    FramebufferDesc desc;
    bool realized = false;
};

struct GfxLayoutRecord {
    explicit GfxLayoutRecord(const VertexLayoutDesc& layout) : desc(layout) {
        for (u32 i = 0; i < desc.attributeCount; ++i) {
            const u32 slot = desc.attributes[i].bufferSlot;
            if (slot < MAX_VERTEX_BUFFER_SLOTS) bufferSlots |= 1u << slot;
        }
    }

    VertexLayoutDesc desc;
    u32 bufferSlots = 0;
};

struct GfxPipelineRecord {
    PipelineDesc desc;
};

struct GfxTimerQueryRecord {
    bool realized = false;
};

/**
 * @brief Records by sequential id, in blocks that stay where they are: a lookup is two indices and references stay stable.
 * @details An id is never given out again. A block whose records are all gone gives its memory back, so what a table holds
 *          follows the objects there are and not the ones there have been.
 */
template <typename Record>
class GfxRecordTable {
    static constexpr u32 kBlockShift = 5;
    static constexpr u32 kBlockSize = 1u << kBlockShift;
    struct Block {
        std::optional<Record> slots[kBlockSize];
        u32 live = 0;
    };
    using Blocks = std::vector<Unique<Block>>;

public:
    u32 insert(Record record) {
        const u32 at = given_++;
        if ((at >> kBlockShift) == blocks_.size()) blocks_.push_back(makeUnique<Block>());
        Block& block = *blocks_[at >> kBlockShift];
        block.slots[at & (kBlockSize - 1)].emplace(std::move(record));
        ++block.live;
        ++live_;
        return at + 1;
    }

    Record* find(u32 id) {
        std::optional<Record>* slot = slotOf(blocks_, id, given_);
        return slot && *slot ? &**slot : nullptr;
    }

    const Record* find(u32 id) const {
        const std::optional<Record>* slot = slotOf(blocks_, id, given_);
        return slot && *slot ? &**slot : nullptr;
    }

    bool erase(u32 id) {
        std::optional<Record>* slot = slotOf(blocks_, id, given_);
        if (!slot || !*slot) return false;
        slot->reset();
        --live_;
        const u32 at = (id - 1) >> kBlockShift;
        // The block that ids are still given out of stays.
        if (--blocks_[at]->live == 0 && given_ >= (at + 1) << kBlockShift) blocks_[at].reset();
        return true;
    }

    u32 size() const { return live_; }

    /** The blocks there is memory for. */
    u32 blocksHeld() const {
        u32 held = 0;
        for (const auto& block : blocks_) held += block ? 1u : 0u;
        return held;
    }

    /** Every live record as (id, record), in creation order: what a structured binding over the old map gave. */
    template <typename Table, typename Ref>
    class View {
    public:
        class iterator {
        public:
            iterator(Table* table, u32 id) : table_(table), id_(id) { skip(); }
            // An lvalue, so `for (auto& [id, record] : table.all())` binds as it did over the map.
            std::pair<u32, Ref>& operator*() const { current_.emplace(id_, *table_->find(id_)); return *current_; }
            iterator& operator++() { ++id_; skip(); return *this; }
            bool operator!=(const iterator& other) const { return id_ != other.id_; }
            bool operator==(const iterator& other) const { return id_ == other.id_; }
        private:
            void skip() { id_ = table_->nextLive(id_); }
            Table* table_;
            u32 id_;
            mutable std::optional<std::pair<u32, Ref>> current_;
        };
        explicit View(Table* table) : table_(table) {}
        iterator begin() const { return iterator(table_, 1); }
        iterator end() const { return iterator(table_, table_->given_ + 1); }
    private:
        Table* table_;
    };

    View<GfxRecordTable, Record&> all() { return View<GfxRecordTable, Record&>(this); }
    View<const GfxRecordTable, const Record&> all() const { return View<const GfxRecordTable, const Record&>(this); }

private:
    static std::optional<Record>* slotOf(const Blocks& blocks, u32 id, u32 given) {
        if (id == 0 || id > given) return nullptr;
        Block* block = blocks[(id - 1) >> kBlockShift].get();
        return block ? &block->slots[(id - 1) & (kBlockSize - 1)] : nullptr;
    }

    /** The first id from @p id on whose record is there, or the one after the last given out. */
    u32 nextLive(u32 id) const {
        while (id <= given_) {
            const Block* block = blocks_[(id - 1) >> kBlockShift].get();
            if (!block || block->live == 0) {
                id = (((id - 1) >> kBlockShift) + 1) * kBlockSize + 1;
            } else if (block->slots[(id - 1) & (kBlockSize - 1)]) {
                return id;
            } else {
                ++id;
            }
        }
        return given_ + 1;
    }

    Blocks blocks_;
    u32 given_ = 0;
    u32 live_ = 0;
};

/** A pipeline description's hash: every field, as the equality compares them. */
struct PipelineDescHash {
    size_t operator()(const PipelineDesc& d) const noexcept {
        u64 h = hash::kFnv64Offset;
        const auto mix = [&h](u64 v) { h = hash::fnv1aWord(h, v); };
        mix(static_cast<u32>(d.program));
        mix(static_cast<u32>(d.vertexLayout));
        mix(static_cast<u32>(d.blend));
        mix(static_cast<u32>(d.stencil));
        mix(static_cast<u32>(d.topology));
        mix(static_cast<u16>(d.depthBias));
        mix((u64(d.blendEnabled) << 0) | (u64(d.depthTest) << 1) | (u64(d.depthWrite) << 2) | (u64(d.cullEnabled) << 3)
            | (u64(d.cullFront) << 4) | (u64(d.alphaToCoverage) << 5) | (u64(d.gbuffer) << 6) | (u64(d.albedo) << 7)
            | (u64(d.colorWrite) << 8) | (u64(d.depthPrepass) << 9) | (u64(d.layerAlpha) << 10) | (u64(d.surfaceOverlay) << 11));
        return static_cast<size_t>(h);
    }
};

/** @brief A Sourced object that has storage again and is waiting for its contents. */
struct GfxOwedContent {
    enum class Kind : u8 { Buffer, Texture };
    Kind kind;
    u32 id;
    u32 provider;
    u32 key;
};

class GfxResourceRegistry {
public:
    GfxRecordTable<GfxBufferRecord> buffers;
    GfxRecordTable<GfxTextureRecord> textures;
    GfxRecordTable<GfxProgramRecord> programs;
    GfxRecordTable<GfxComputeRecord> computes;
    GfxRecordTable<GfxFramebufferRecord> framebuffers;
    GfxRecordTable<GfxLayoutRecord> layouts;
    GfxRecordTable<GfxPipelineRecord> pipelines;
    GfxRecordTable<GfxTimerQueryRecord> timerQueries;

    /** @brief An existing pipeline with this description, or 0. A hash lookup: a pipeline is asked for at every change of state. */
    u32 findPipeline(const PipelineDesc& desc) const {
        const auto it = pipelineIndex_.find(desc);
        return it != pipelineIndex_.end() ? it->second : 0;
    }

    /** @brief The pipeline with this description, made if there is none. It goes with the program or the layout it names. */
    u32 internPipeline(const PipelineDesc& desc) {
        if (const u32 existing = findPipeline(desc)) return existing;
        const u32 id = pipelines.insert(GfxPipelineRecord{desc});
        pipelineIndex_.emplace(desc, id);
        return id;
    }

    /** @brief Forget the pipelines @p gone says yes to, each told to @p erased. Ids are never given out again, so a handle still held finds nothing. */
    template <typename Gone, typename Erased>
    void erasePipelinesIf(Gone gone, Erased erased) {
        for (auto it = pipelineIndex_.begin(); it != pipelineIndex_.end();) {
            if (gone(it->first)) {
                pipelines.erase(it->second);
                erased(it->second);
                it = pipelineIndex_.erase(it);
            } else {
                ++it;
            }
        }
    }

    std::vector<GfxOwedContent> owed() const {
        std::vector<GfxOwedContent> out;
        for (const auto& [id, record] : buffers.all()) {
            if (record.owed) {
                out.push_back({GfxOwedContent::Kind::Buffer, id,
                               record.content.provider(), record.content.key()});
            }
        }
        for (const auto& [id, record] : textures.all()) {
            if (record.owed) {
                out.push_back({GfxOwedContent::Kind::Texture, id,
                               record.content.provider(), record.content.key()});
            }
        }
        return out;
    }

private:
    std::unordered_map<PipelineDesc, u32, PipelineDescHash> pipelineIndex_;
};

}  // namespace esengine
