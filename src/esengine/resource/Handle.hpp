// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Handle.hpp
 * @brief   Type-safe resource handles: an index plus a generation, no ownership.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "../core/Types.hpp"

#include <functional>

namespace esengine::resource {

// =============================================================================
// Handle Template
// =============================================================================

/**
 * @brief Identifies a resource in a ResourcePool. Copying or dropping a handle
 *        does not change the resource's lifetime; ResourceManager's
 *        acquire/release does.
 */
template<typename T>
class Handle {
public:
    using IdType = u32;

    // The resource split is 20+12, independent of the ECS entity split.
    using Layout = PackedId<20, 12>;
    static constexpr u32 INDEX_BITS = Layout::INDEX_BITS;
    static constexpr u32 GEN_BITS = Layout::GEN_BITS;
    static constexpr u32 INDEX_MASK = Layout::INDEX_MASK;
    static constexpr u32 GEN_MASK = Layout::GEN_MASK;
    static constexpr IdType INVALID = 0;

    Handle() = default;

    explicit Handle(IdType id) : id_(id) {}

    static Handle fromParts(u32 index, u32 generation) {
        return Handle(Layout::pack(index, generation));
    }

    bool isValid() const { return id_ != INVALID; }

    IdType id() const { return id_; }

    u32 index() const { return Layout::indexOf(id_); }

    u32 generation() const { return Layout::generationOf(id_); }

    static u32 extractIndex(IdType packed) { return Layout::indexOf(packed); }

    static u32 extractGeneration(IdType packed) { return Layout::generationOf(packed); }

    bool operator==(const Handle& other) const { return id_ == other.id_; }

    bool operator!=(const Handle& other) const { return id_ != other.id_; }

    explicit operator bool() const { return isValid(); }

private:
    IdType id_ = INVALID;
};

// =============================================================================
// SharedHandle (RAII wrapper)
// =============================================================================

/**
 * @brief Calls the release function when the last copy is destroyed; get()
 *        gives the plain Handle for hot paths.
 */
template<typename T>
class SharedHandle {
public:
    using ReleaseFunc = std::function<void(Handle<T>)>;

    SharedHandle() = default;

    static SharedHandle make(Handle<T> handle, ReleaseFunc release) {
        SharedHandle sh;
        if (handle.isValid()) {
            sh.state_ = std::make_shared<State>(handle, std::move(release));
        }
        return sh;
    }

    Handle<T> get() const { return state_ ? state_->handle : Handle<T>{}; }

    bool isValid() const { return state_ && state_->handle.isValid(); }
    explicit operator bool() const { return isValid(); }

    /** @brief Drops this copy's share; the release runs once no copy holds one. */
    void reset() { state_.reset(); }

private:
    struct State {
        Handle<T> handle;
        ReleaseFunc release;

        State(Handle<T> h, ReleaseFunc r) : handle(h), release(std::move(r)) {}
        ~State() {
            if (handle.isValid() && release) {
                release(handle);
            }
        }

        State(const State&) = delete;
        State& operator=(const State&) = delete;
    };

    Shared<State> state_;
};

}  // namespace esengine::resource

// =============================================================================
// Forward Declarations
// =============================================================================

namespace esengine {
    class Shader;
    class Texture;
    class VertexBuffer;
    class IndexBuffer;
    class Mesh;
    class Environment;
    class ProbeVolume;
}

// Never defined natively: spine runs in a side module, but SpineAnimation keeps
// its skeleton-data handle field so the component layout and hash stay the same.
namespace esengine::spine {
    struct SpineSkeletonData;
}

namespace esengine::text {
    class BitmapFont;
}

// =============================================================================
// Handle Type Aliases
// =============================================================================

namespace esengine::resource {

using ShaderHandle = Handle<esengine::Shader>;

using TextureHandle = Handle<esengine::Texture>;

using VertexBufferHandle = Handle<esengine::VertexBuffer>;

using IndexBufferHandle = Handle<esengine::IndexBuffer>;

using MeshHandle = Handle<esengine::Mesh>;

using EnvironmentHandle = Handle<esengine::Environment>;

using ProbeVolumeHandle = Handle<esengine::ProbeVolume>;

using SpineDataHandle = Handle<esengine::spine::SpineSkeletonData>;

using BitmapFontHandle = Handle<esengine::text::BitmapFont>;

using SharedShaderHandle = SharedHandle<esengine::Shader>;

using SharedTextureHandle = SharedHandle<esengine::Texture>;

using SharedBitmapFontHandle = SharedHandle<esengine::text::BitmapFont>;

}  // namespace esengine::resource

// =============================================================================
// Std Hash Support
// =============================================================================

namespace std {

template<typename T>
struct hash<esengine::resource::Handle<T>> {
    size_t operator()(const esengine::resource::Handle<T>& handle) const noexcept {
        return hash<esengine::u32>{}(handle.id());
    }
};

}  // namespace std
