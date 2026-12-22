// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    LightGrid.hpp
 * @brief   Sorts a frame's lights into a grid of the view with a compute kernel, for a device that has one (WebGPU).
 * @details The lights past the loop's sixteen are in a storage buffer and the kernel writes, for each cell of the view, a bit per
 *          light that can reach it: sixteen by twelve by twenty four cells of space for a 3D surface, and a finer layer of the
 *          plane flat surfaces are lit in. A fragment reads the bits of its cell alone, so a scene's lights cost a pixel what
 *          stands round it, and a frame can carry a thousand. Where a device has no kernels the block's tiles do it (TiledLights.hpp).
 */
#pragma once

#include "../../core/Derived.hpp"
#include "../../core/Types.hpp"
#include "../rhi/GfxEnums.hpp"
#include "../store/LightStore.hpp"

#include <glm/glm.hpp>

#include <array>
#include <string>
#include <utility>
#include <vector>

namespace esengine {

class GfxDevice;

/// The views of one frame that are lit, each with cells of its own: a reflection is drawn between the scene's passes.
enum class LightView : u8 { Main, Reflection, Probe };
inline constexpr usize LIGHT_VIEW_COUNT = 3;

/// The kernel's own numbers for a view, as it reads them.
struct LightGridView {
    /// The rows of the view's matrix a picture's x, y and w come from, and the one its slices measure depth by.
    glm::vec4 x{0.0f}, y{0.0f}, w{0.0f}, depth{0.0f};
    /// x and y = LightSlicing's scale and bias, z = the depth of the plane flat surfaces are lit in.
    glm::vec4 slicing{0.0f};
    /// x = lights, y = words a cell takes, z = words of all cells, w = 1 for a parallel view.
    glm::uvec4 counts{0u};

    bool operator==(const LightGridView&) const = default;
};

/// What the kernel is told about @p lights in @p viewProjection.
LightGridView lightGridView(const LightStore& lights, const glm::mat4& viewProjection, f32 planeZ);

class LightGrid {
public:
    explicit LightGrid(GfxDevice& device) : device_(device) {}
    ~LightGrid();
    LightGrid(const LightGrid&) = delete;
    LightGrid& operator=(const LightGrid&) = delete;

    /// Whether this device sorts lights: it has kernels, and these compiled.
    bool available();

    /// Fills @p view's cells for the lights @p lights holds, as they are now. Call outside a render pass, before the pass that is
    /// lit by them. Cells already filled for the same lights through the same view stand.
    void sort(LightView view, const LightStore& lights, const glm::mat4& viewProjection, f32 planeZ);

    /// What a draw lit through @p view reads.
    LightGridBuffers buffers(LightView view) const { return {lights_.buffer, cells_[static_cast<usize>(view)].words.buffer}; }

    /// Kernels dispatched since the counter was last taken.
    u32 takeDispatches() { return std::exchange(dispatches_, 0u); }

    static std::string kernelSource();

private:
    struct Block {
        BufferHandle buffer = BufferHandle::Invalid;
        u32 capacity = 0;
    };
    struct Cells {
        Block words;
        Block run;
        LightGridView view;
        u64 lights = 0;
        Stamp filled;
    };

    bool reserve(Block& block, GfxBufferUsage usage, u32 bytes);
    bool uploadLights(const LightStore& lights);

    GfxDevice& device_;
    ComputeHandle kernel_ = ComputeHandle::Invalid;
    bool failed_ = false;
    Block lights_;
    /// The lights the buffer holds, as bytes, and how many times it was written: what a view's cells were filled from.
    std::vector<u8> uploaded_;
    std::vector<u8> packed_;
    u64 lights_version_ = 0;
    Stamp lights_on_;
    std::array<Cells, LIGHT_VIEW_COUNT> cells_;
    u32 dispatches_ = 0;
};

}  // namespace esengine
