// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    SkeletalModule.hpp
 * @brief   Runtime-agnostic parts every 2D skeletal side module shares: handles,
 *          texture/blend batching, returned-string storage and an event queue.
 */
#pragma once

#include <cstdint>
#include <cstring>
#include <iterator>
#include <string>
#include <unordered_map>
#include <vector>

namespace es::skeletal {

/// Interleaved x,y,u,v,r,g,b,a per vertex, the layout the SDK reads back.
constexpr int VERTEX_FLOATS = 8;

/// 16-bit indices, so a batch closes before one would wrap.
constexpr std::size_t MAX_BATCH_VERTICES = 65535;

/**
 * Append-only storage that keeps its allocation when emptied. A bare vector costs
 * a per-element check (`push_back`) or a zero-fill (`resize`) on every frame's
 * thousands of writes.
 */
template <class T>
class Buffer {
public:
    void clear() { size_ = 0; }

    /// Room for `count` more, to write through. The next append invalidates it.
    T* append(std::size_t count) {
        if (size_ + count > storage_.size()) storage_.resize(size_ + count);
        T* at = storage_.data() + size_;
        size_ += count;
        return at;
    }

    std::size_t size() const { return size_; }
    const T* data() const { return storage_.data(); }
    const T& operator[](std::size_t index) const { return storage_[index]; }

    std::size_t capacity() const { return storage_.capacity(); }

private:
    std::vector<T> storage_;
    std::size_t size_ = 0;
};

struct MeshBatch {
    Buffer<float> vertices;
    Buffer<std::uint16_t> indices;
    std::uint32_t texture = 0;
    int blendMode = 0;
    bool premultipliedColor = false;
};

struct TriangleSink {
    virtual ~TriangleSink() = default;
    virtual void setPremultipliedColor(bool) {}
    virtual void emit(const float* positions, const float* uvs, int vertexCount,
                      const std::uint16_t* indices, int indexCount,
                      std::uint32_t texture, int blendMode, const float rgba[4]) = 0;
};

/**
 * The batches of one extraction, in slots that are reopened rather than destroyed.
 * Capacity stays at the high-water mark until the module goes; trimming it on a
 * small frame would be a per-frame free.
 */
class BatchList {
public:
    struct Capacity {
        std::size_t slots = 0;
        std::size_t vertexFloats = 0;
        std::size_t indices = 0;
    };

    /// Slots are emptied by `open`, not here; nothing reaches a slot past the extent but `open`.
    void reset() { active_ = 0; }

    /// The reference is good until the next `open`, which may move every slot.
    MeshBatch& open(std::uint32_t texture, int blendMode, bool premultipliedColor = false) {
        if (active_ == slots_.size()) slots_.emplace_back();
        MeshBatch& fresh = slots_[active_++];
        fresh.vertices.clear();
        fresh.indices.clear();
        fresh.texture = texture;
        fresh.blendMode = blendMode;
        fresh.premultipliedColor = premultipliedColor;
        return fresh;
    }

    /// Valid only while `size()` is nonzero.
    MeshBatch& back() { return slots_[active_ - 1]; }

    std::size_t size() const { return active_; }
    const MeshBatch& operator[](std::size_t index) const { return slots_[index]; }
    const MeshBatch* begin() const { return slots_.data(); }
    const MeshBatch* end() const { return slots_.data() + active_; }

    /// The whole pool, idle slots included.
    Capacity capacity() const {
        Capacity total;
        total.slots = slots_.size();
        for (const MeshBatch& slot : slots_) {
            total.vertexFloats += slot.vertices.capacity();
            total.indices += slot.indices.capacity();
        }
        return total;
    }

private:
    std::vector<MeshBatch> slots_;
    std::size_t active_ = 0;
};

/**
 * A texture, blend or premultiply change starts a new batch, as does filling one.
 * Batching is sequential: a state that returns after another starts a new batch,
 * which keeps draw order. Bound to a list so a module can pose into a scratch list
 * without disturbing the one its getters serve.
 */
class BatchCollector final : public TriangleSink {
public:
    explicit BatchCollector(BatchList& into) : batches_(into) {}
    void setPremultipliedColor(bool value) override { premultipliedColor_ = value; }

    void emit(const float* positions, const float* uvs, int vertexCount,
              const std::uint16_t* indices, int indexCount,
              std::uint32_t texture, int blendMode, const float rgba[4]) override {
        if (vertexCount <= 0 || indexCount <= 0) return;

        MeshBatch& batch = batchFor(texture, blendMode, vertexCount);
        const auto base = static_cast<std::uint16_t>(batch.vertices.size() / VERTEX_FLOATS);

        float* vertex = batch.vertices.append(
            static_cast<std::size_t>(vertexCount) * VERTEX_FLOATS);
        for (int i = 0; i < vertexCount; ++i, vertex += VERTEX_FLOATS) {
            vertex[0] = positions[i * 2];
            vertex[1] = positions[i * 2 + 1];
            vertex[2] = uvs[i * 2];
            vertex[3] = uvs[i * 2 + 1];
            vertex[4] = rgba[0];
            vertex[5] = rgba[1];
            vertex[6] = rgba[2];
            vertex[7] = rgba[3];
        }

        std::uint16_t* index = batch.indices.append(static_cast<std::size_t>(indexCount));
        for (int i = 0; i < indexCount; ++i) {
            index[i] = static_cast<std::uint16_t>(base + indices[i]);
        }
    }

private:
    MeshBatch& batchFor(std::uint32_t texture, int blendMode, int incomingVertices) {
        if (batches_.size() > 0) {
            MeshBatch& open = batches_.back();
            const bool sameState = texture == open.texture && blendMode == open.blendMode
                && premultipliedColor_ == open.premultipliedColor;
            const bool fits =
                open.vertices.size() / VERTEX_FLOATS + static_cast<std::size_t>(incomingVertices)
                <= MAX_BATCH_VERTICES;
            if (sameState && fits) return open;
        }
        return batches_.open(texture, blendMode, premultipliedColor_);
    }

    BatchList& batches_;
    bool premultipliedColor_ = false;
};

/** Ids are never reused within a run, so a stale handle gets null rather than another object. */
template <class T>
class HandleTable {
public:
    int add(T value) {
        const int id = next_++;
        items_.emplace(id, std::move(value));
        return id;
    }

    T* find(int id) {
        auto it = items_.find(id);
        return it == items_.end() ? nullptr : &it->second;
    }

    bool erase(int id) { return items_.erase(id) > 0; }

    template <class Pred>
    void eraseIf(Pred pred) {
        for (auto it = items_.begin(); it != items_.end();) {
            it = pred(it->second) ? items_.erase(it) : std::next(it);
        }
    }

    void clear() { items_.clear(); }

private:
    std::unordered_map<int, T> items_;
    int next_ = 1;
};

/**
 * Storage behind every returned `const char*`: one buffer, overwritten per call.
 * The SDK copies what it reads before calling again.
 */
class StringBuffer {
public:
    const char* publish(const char* text) {
        buffer_ = text ? text : "";
        return buffer_.c_str();
    }

    /// `["a","b"]` from an indexed getter.
    template <class Fn>
    const char* publishArray(int count, Fn nameAt) {
        buffer_ = "[";
        for (int i = 0; i < count; ++i) {
            if (i > 0) buffer_ += ',';
            const char* name = nameAt(i);
            buffer_ += '"';
            buffer_ += name ? name : "";
            buffer_ += '"';
        }
        buffer_ += ']';
        return buffer_.c_str();
    }

    /// For shapes the helpers do not cover; assign, then return `c_str()`.
    std::string& raw() { return buffer_; }

private:
    std::string buffer_;
};

/// Borrowed from the runtime's own data.
struct EventStrings {
    const char* animationName = nullptr;
    const char* eventName = nullptr;
    const char* stringValue = nullptr;
};

/**
 * Events queued for the caller to drain after an update. Everything rides in one
 * float array; the integers ride as their bit patterns. Overflow is dropped: more
 * events than this in a frame means a runaway animation.
 */
class EventBuffer {
public:
    static constexpr int MAX_PER_UPDATE = 64;

    void clear() {
        values_.clear();
        strings_.clear();
        count_ = 0;
    }

    void push(int kind, int track, float floatValue, int intValue, EventStrings strings) {
        if (count_ >= MAX_PER_UPDATE) return;
        pushBits(kind);
        pushBits(track);
        values_.push_back(floatValue);
        pushBits(intValue);
        strings_.push_back(strings);
        ++count_;
    }

    int count() const { return count_; }
    const float* values() const { return values_.data(); }
    /// Lets a caller size the buffer without assuming this packing's stride.
    std::size_t byteLength() const { return values_.size() * sizeof(float); }
    const EventStrings* strings(int index) const {
        return index >= 0 && index < count_ ? &strings_[static_cast<std::size_t>(index)] : nullptr;
    }

private:
    void pushBits(int value) {
        float bits;
        std::memcpy(&bits, &value, sizeof(bits));
        values_.push_back(bits);
    }

    std::vector<float> values_;
    std::vector<EventStrings> strings_;
    int count_ = 0;
};

}  // namespace es::skeletal
