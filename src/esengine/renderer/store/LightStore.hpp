// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    LightStore.hpp
 * @brief   The CPU mirror and UBO of per-frame lights, owned by RenderContext.
 */
#pragma once

#include "../rhi/GfxEnums.hpp"
#include "./LightConstants.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <glm/glm.hpp>
#include <limits>
#include <span>
#include <vector>

namespace esengine {

class GfxDevice;

/// The storage a fragment reads the grid from: the frame's lights, and the cells of one view (LightGrid.hpp).
struct LightGridBuffers {
    BufferHandle lights = BufferHandle::Invalid;
    BufferHandle cells = BufferHandle::Invalid;
};

/**
 * @brief Holds the per-frame 2D lights and their GPU UBO. Mirrors MaterialStore's UBO lifecycle
 *        (lazy create, dirty upload, device-owned free).
 */
class LightStore {
public:
    /// The render path uses this device to create/upload/delete the lighting UBO.
    void setDevice(GfxDevice* device) { device_ = device; }

    /// Begins a frame's collection: zeroes ambient + all light slots (inactive slots contribute
    /// nothing because their intensity is 0) and marks the UBO for re-upload.
    void clear() {
        data_ = LightConstants{};
        count_ = 0;
        tiledCount_ = 0;
        gridLights_.clear();
        marked_ = false;
        loopTileBits_ = 0;
        loopTileBits3D_ = 0;
        hasEnvironment_ = false;
        dirty_ = true;
    }

    /// Adds an ambient term (rgb already scaled by intensity). Ambient lights sum rather than
    /// occupy a slot. The alpha tracks the active non-ambient light count for shader early-out.
    void addAmbient(const glm::vec3& color) {
        data_.ambient.x += color.x;
        data_.ambient.y += color.y;
        data_.ambient.z += color.z;
        dirty_ = true;
    }

    /// How far a hemisphere Ambient light moves the ambient term between a surface facing up and one
    /// facing down (ground minus sky, already scaled by intensity). Sums the way the term itself does.
    void addAmbientGround(const glm::vec3& delta) {
        data_.ambientGround.x += delta.x;
        data_.ambientGround.y += delta.y;
        data_.ambientGround.z += delta.z;
        dirty_ = true;
    }

    /// Appends a point/directional light. Silently drops past MAX_LIGHTS (the fixed shader loop
    /// bound); callers keep the most significant lights first if they exceed the cap.
    /// @p baked: a lightmap holds its direct light (Light::bakedDirect), so surfaces that draw one leave it out.
    void addLight(const GpuLight& light, bool baked = false) {
        if (count_ >= MAX_LIGHTS) return;
        if (data_.shadowParams.z == 0.0f && light.posDir.z > 0.5f && light.posDir.z < 1.5f && light.color.a > 0.0f) {
            data_.shadowParams.z = static_cast<f32>(count_ + 1);
        }
        if (baked) data_.bakedLights.x |= 1u << count_;
        data_.lights[count_++] = light;
        data_.ambient.w = static_cast<f32>(count_);
        dirty_ = true;
    }

    /// Whether the lights past the loop's sixteen go to a grid a compute kernel fills instead of the block's tiles. Asked for each
    /// frame, before the first of them: LightGrid.hpp carries more of them and tells them apart in space.
    void useGrid(bool grid) { grid_ = grid; }
    bool usesGrid() const { return grid_; }
    /// How many lights past the sixteen this frame can carry.
    u32 tiledCapacity() const { return grid_ ? MAX_GRID_LIGHTS : MAX_TILED_LIGHTS; }

    /// Appends a positional light past the loop's sixteen. markLights says where it reaches once they are all in.
    /// Returns false past tiledCapacity.
    bool addTiledLight(const GpuLight& light, bool baked = false) {
        if (tiledCount_ >= tiledCapacity()) return false;
        if (grid_) {
            if (tiledCount_ == 0) gridBaked_.fill(0u);
            if (baked) gridBaked_[tiledCount_ / 32] |= 1u << (tiledCount_ % 32);
            gridLights_.push_back(light);
        } else {
            if (baked) data_.bakedLights[1 + static_cast<i32>(tiledCount_ / 32)] |= 1u << (tiledCount_ % 32);
            data_.tiledLights[tiledCount_] = light;
        }
        ++tiledCount_;
        data_.tileInfo.x = static_cast<f32>(tiledCount_);
        dirty_ = true;
        return true;
    }

    /// What the draws after the next uploadAndBind read the grid from: the cells of the view they are drawn through.
    void setGridBuffers(const LightGridBuffers& buffers) { gridBuffers_ = buffers; }

    const GpuLight& tiledLight(u32 index) const { return grid_ ? gridLights_[index] : data_.tiledLights[index]; }
    std::span<const GpuLight> gridLights() const { return gridLights_; }
    const std::array<u32, MAX_GRID_LIGHTS / 32>& gridBaked() const { return gridBaked_; }

    /// Marks the collected lights for another view without changing their identity, illumination or shadow assignments.
    /// Call again with the source view after drawing a reflection; its post-processing also reads this block.
    void setTiledView(const glm::mat4& viewProjection) {
        if (tiledCount_ == 0 && !marked_) return;
        markLights(viewProjection);
    }

    /// How deep @p viewProjection's slices are cut: between the nearest and the farthest any light it sees reaches.
    LightSlicing slicingOf(const glm::mat4& viewProjection) const {
        const LightDepthAxis axis = lightDepthAxis(viewProjection);
        glm::vec2 span(std::numeric_limits<f32>::max(), std::numeric_limits<f32>::lowest());
        const auto take = [&](const GpuLight& light) {
            if (isDirectional(light) || light.color.a == 0.0f) return;
            const LightSphere sphere = lightSphere(light);
            if (!sphereInView(viewProjection, sphere)) return;
            const glm::vec2 reach = axis.span(sphere);
            span = {std::min(span.x, reach.x), std::max(span.y, reach.y)};
        };
        for (u32 i = 0; i < count_; ++i) take(data_.lights[i]);
        for (u32 i = 0; i < tiledCount_; ++i) take(tiledLight(i));
        return lightSlicing(axis, span);
    }

    /**
     * @brief Marks which tiles of the picture and which slices of its depth each light can reach, through @p viewProjection. Call
     *        once all are added.
     * @details The loop's lights have a bit for a flat lit surface, which a view that lets depth into the picture's x and y cannot
     *          exclude one from, and one for a 3D surface. Flat surfaces read no slices, so the slices are marked by a spot's cone
     *          and the tiles, which both kinds read past the sixteen, by its whole sphere. A kernel that sorts those marks them itself.
     */
    void markLights(const glm::mat4& viewProjection) {
        auto* masks = reinterpret_cast<u32(*)[4]>(data_.tileMask);
        auto* slices = reinterpret_cast<u32(*)[4]>(data_.tileSlice);
        std::fill_n(data_.tileMask, TILE_COLUMNS * TILE_ROWS, glm::uvec4(0u));
        std::fill_n(data_.tileSlice, TILE_SLICES, glm::uvec4(0u));
        const LightDepthAxis axis = lightDepthAxis(viewProjection);
        const LightSlicing slicing = slicingOf(viewProjection);
        const auto markSlices = [&](const LightSphere& sphere, u32 index) {
            u32 first = 0, last = 0;
            if (!slicing.range(axis.span(sphere), TILE_SLICES, first, last)) return;
            for (u32 s = first; s <= last; ++s) slices[s][index >> 5] |= 1u << (index & 31u);
        };
        const auto markAll = [](u32 (*words)[4], u32 rows, u32 index) {
            for (u32 row = 0; row < rows; ++row) words[row][index >> 5] |= 1u << (index & 31u);
        };
        for (u32 i = 0; !grid_ && i < tiledCount_; ++i) {
            const GpuLight& light = data_.tiledLights[i];
            markLightTiles(viewProjection, lightPosition(light), widenedReach(light.posDir.w), i, masks);
            markSlices(lightSphere(light), i);
        }
        const bool flatView = isParallelView(viewProjection) && viewProjection[2][0] == 0.0f && viewProjection[2][1] == 0.0f;
        constexpr u32 kFlat = 96u, kSpace = 112u;
        for (u32 i = 0; i < count_; ++i) {
            const GpuLight& light = data_.lights[i];
            const bool directional = isDirectional(light);
            // In space, first: a directional light reaches every tile, a dark slot none, a point or a spot its sphere.
            if (directional) {
                markAll(masks, TILE_COLUMNS * TILE_ROWS, kSpace + i);
                markAll(slices, TILE_SLICES, kSpace + i);
            } else if (light.color.a != 0.0f) {
                const LightSphere sphere = lightSphere(light);
                markLightTiles(viewProjection, sphere.centre, sphere.radius, kSpace + i, masks);
                markSlices(sphere, kSpace + i);
            }
            if (!flatView || directional) {
                markAll(masks, TILE_COLUMNS * TILE_ROWS, kFlat + i);
            } else if (light.color.a != 0.0f) {
                markLightTiles(viewProjection, lightPosition(light), widenedReach(light.posDir.w), kFlat + i, masks);
            }
        }
        data_.tileView = viewProjection;
        loopTileBits_ = 0;
        loopTileBits3D_ = 0;
        for (u32 t = 0; t < TILE_COLUMNS * TILE_ROWS; ++t) {
            loopTileBits_ += static_cast<u32>(std::popcount(masks[t][3] & 0xFFFFu));
            loopTileBits3D_ += static_cast<u32>(std::popcount(masks[t][3] >> 16));
        }
        u32 sliceBits3D = 0;
        for (u32 s = 0; s < TILE_SLICES; ++s) sliceBits3D += static_cast<u32>(std::popcount(slices[s][3] >> 16));
        const u32 everyTile = count_ * TILE_COLUMNS * TILE_ROWS;
        const bool excludes3D = loopTileBits3D_ < everyTile || sliceBits3D < count_ * TILE_SLICES;
        data_.tileInfo = glm::vec4(static_cast<f32>(tiledCount_), slicing.scale, slicing.bias,
                                   (loopTileBits_ < everyTile ? 1.0f : 0.0f) + (excludes3D ? 2.0f : 0.0f) + (slicing.linear ? 4.0f : 0.0f));
        marked_ = true;
        dirty_ = true;
    }

    /**
     * @brief Whether a loop light shades a surface somewhere in the box (centre, half extents) directly: one it is inside the reach of,
     *        and, where the surface draws a lightmap, one whose direct light the bake does not hold.
     * @details The tiled lights are not asked: the lighting that leaves this code out (ES_LIGHT_MOBILE) does not draw them.
     */
    bool reachesBox(const glm::vec3& centre, const glm::vec3& half, bool lightmapped) const {
        for (u32 i = 0; i < count_; ++i) {
            const GpuLight& light = data_.lights[i];
            if (light.color.a <= 0.0f || (lightmapped && (data_.bakedLights.x & (1u << i)))) continue;
            if (isDirectional(light)) return true;
            const f32 radius = widenedReach(light.posDir.w);
            const glm::vec3 away = glm::max(glm::abs(glm::vec3(light.posDir.x, light.posDir.y, light.shadow.z) - centre) - half, glm::vec3(0.0f));
            // Written so that a box or a light that is not a number is reached.
            if (!(glm::dot(away, away) > radius * radius)) return true;
        }
        return false;
    }

    u32 tiledCount() const { return tiledCount_; }

    /// How many (screen tile, loop light) pairs the last markLights left set: 192 tiles times the lights when nothing could be
    /// told apart, far fewer under local lights. No pixel shows a light that is skipped, so this is what a gate reads.
    u32 loopTileBits() const { return loopTileBits_; }
    /// The tiles the loop's lights reach a 3D surface on, summed over lights (the masks' upper half).
    u32 loopTileBits3D() const { return loopTileBits3D_; }
    /// How many (tile, slice, light) triples a 3D surface still works out, over the loop's lights and the block's tiled ones.
    /// Counted when asked for: a gate reads it, a frame does not.
    u32 cellBits() const {
        u32 bits = 0;
        for (const glm::uvec4& tile : data_.tileMask) {
            for (const glm::uvec4& slice : data_.tileSlice) {
                const glm::uvec4 both = tile & slice;
                bits += static_cast<u32>(std::popcount(both.x) + std::popcount(both.y) + std::popcount(both.z) + std::popcount(both.w >> 16));
            }
        }
        return bits;
    }

    i32 primarySunSlot() const { return static_cast<i32>(data_.shadowParams.z) - 1; }

    /// The direction toward the scene's primary sun, with w marking whether one is present.
    glm::vec4 primarySun() const {
        const i32 slot = primarySunSlot();
        if (slot < 0) return glm::vec4(0.0f);
        const glm::vec4& direction = data_.lights[slot].posDir;
        return glm::vec4(-glm::normalize(glm::vec3(direction.x, direction.y, direction.w)), 1.0f);
    }

    /// Hands over the shadow tiles a frame rendered: per tile a world -> clip matrix
    /// and the atlas rect it was drawn into (bias in w), plus the params whose x is
    /// the master switch. Zeroed when nothing cast, so no matrix outlives its map.
    void setShadowTiles(const glm::mat4* matrices, const glm::vec4* tiles, u32 count,
                        const glm::vec4& params, const f32* snapPhases = nullptr) {
        for (u32 i = 0; i < MAX_SHADOW_TILES; ++i) {
            data_.shadowMatrix[i] = i < count ? matrices[i] : glm::mat4(1.0f);
            data_.shadowTile[i] = i < count ? tiles[i] : glm::vec4(0.0f);
            if (i < count) {
                const glm::mat4& m = matrices[i];
                const f32 texels = std::max(tiles[i].z / std::max(params.y, 1e-9f), 1.0f);
                const f32 across = glm::length(glm::vec3(m[0].x, m[1].x, m[2].x));
                const f32 depth = glm::length(glm::vec3(m[0].z, m[1].z, m[2].z));
                const bool hasEye = glm::length(glm::vec3(m[0].w, m[1].w, m[2].w)) > 0.5f;
                data_.shadowProjection[i] = {std::max(across * texels, 1e-9f), depth,
                                             hasEye ? 1.0f : (snapPhases ? -snapPhases[i] : 0.0f), 0.0f};
            } else {
                data_.shadowProjection[i] = glm::vec4(0.0f);
            }
        }
        data_.shadowParams = glm::vec4(params.x, params.y, data_.shadowParams.z, params.w);
        dirty_ = true;
    }

    /// Cloud tiles use this slot for the visible square's center and reach
    /// in the tile's light space. Mesh tiles keep their projection data.
    void setCloudShadowCoverage(u32 tile, const glm::vec2& center, f32 reach) {
        data_.shadowProjection[tile] = glm::vec4(center, reach, 0.0f);
        dirty_ = true;
    }

    /// Names the atlas tiles light @p slot casts into. What lets a fragment read the
    /// right map once more than one light has rendered one; a slot nobody names keeps
    /// the zeroed count, which is a light with no map.
    /** @brief Says the directional light in @p slot reads the sky's cloud shadow from atlas tile @p tile (GpuLight::spot.x). */
    void setLightCloudTile(u32 slot, u32 tile) {
        if (slot >= count_) return;
        data_.lights[slot].spot.x = static_cast<f32>(tile + 1);
        dirty_ = true;
    }

    void setLightShadowTiles(u32 slot, u32 first, u32 tiles, bool cascaded = false) {
        if (slot >= count_) return;
        // The two the atlas decides, and nothing else: z is the light's own source size,
        // written when it was collected and not this pass's to overwrite.
        // The layer range this light carries above the count is not the atlas's to overwrite either.
        const f32 range = std::floor(data_.lights[slot].shadowMap.y / LIGHT_TILE_BITS);
        data_.lights[slot].shadowMap.x = static_cast<f32>(first);
        data_.lights[slot].shadowMap.y = static_cast<f32>(tiles) + LIGHT_TILE_BITS * range;
        if (cascaded) {
            for (u32 tile = first; tile < MAX_SHADOW_TILES && tile - first < tiles; ++tile) {
                auto& projection = data_.shadowProjection[tile];
                const f32 texels = data_.shadowTile[tile].z / std::max(data_.shadowParams.y, 1e-9f);
                // Keep the final fade to open light short. Between maps, a thin caster can
                // cover several fine texels but only part of one coarse texel. Blend over
                // eight coarse texels, capped to keep the centre of the fine map sharp.
                projection.w = std::min(12.0f, 0.12f * texels);
                if (tile + 1 < MAX_SHADOW_TILES && tile + 1 - first < tiles) {
                    const f32 nextScale = data_.shadowProjection[tile + 1].x;
                    if (nextScale > 0.0f) {
                        const f32 coarseSpan = 8.0f * projection.x / nextScale;
                        projection.w = std::max(projection.w, std::min(coarseSpan, 0.18f * texels));
                    }
                }
            }
        }
        dirty_ = true;
    }

    /// The first ambient light's environment wins; `yaw` in radians in the tint alpha. @return false if already set.
    bool setEnvironment(const glm::vec3* irradiance, const glm::vec4& params,
                        const glm::vec3& tint, f32 yaw) {
        if (hasEnvironment_) return false;
        for (usize i = 0; i < 9; ++i) data_.envIrradiance[i] = glm::vec4(irradiance[i], 0.0f);
        data_.envParams = params;
        data_.envTint = glm::vec4(tint, yaw);
        hasEnvironment_ = true;
        dirty_ = true;
        return true;
    }

    bool hasEnvironment() const { return hasEnvironment_; }

    /// Ground-bounce loss for faces turned from the sun (Environment::groundShade) in envIrradiance[0].w; 0 leaves the nine as they are.
    /// `up` (Environment::groundUp, a planet's off its pole) rides in [1..3].w and the nine's light from below it in [4..6].w,
    /// worked out here once instead of per pixel. Call after setEnvironment.
    void setEnvironmentGroundShade(f32 shade, const glm::vec3& up = glm::vec3(0.0f, 1.0f, 0.0f)) {
        const f32 length = glm::length(up);
        const glm::vec3 u = length > 1e-6f ? up / length : glm::vec3(0.0f, 1.0f, 0.0f);
        // Straight below, in the frame the nine were baked in: envDirection() in the shader headers turns by -yaw.
        const f32 a = -data_.envTint.w;
        const f32 s = std::sin(a);
        const f32 c = std::cos(a);
        const glm::vec3 d{-(c * u.x + s * u.z), -u.y, -(-s * u.x + c * u.z)};
        const auto& k = data_.envIrradiance;
        const glm::vec3 below = glm::vec3(k[0]) * 0.282095f + glm::vec3(k[1]) * (0.488603f * d.y) +
                                glm::vec3(k[2]) * (0.488603f * d.z) + glm::vec3(k[3]) * (0.488603f * d.x) +
                                glm::vec3(k[4]) * (1.092548f * d.x * d.y) + glm::vec3(k[5]) * (1.092548f * d.y * d.z) +
                                glm::vec3(k[6]) * (0.315392f * (3.0f * d.z * d.z - 1.0f)) +
                                glm::vec3(k[7]) * (1.092548f * d.x * d.z) +
                                glm::vec3(k[8]) * (0.546274f * (d.x * d.x - d.y * d.y));
        const f32 w[7] = {shade, u.x, u.y, u.z, std::max(below.x, 0.0f), std::max(below.y, 0.0f), std::max(below.z, 0.0f)};
        bool changed = false;
        for (usize i = 0; i < 7; ++i) {
            if (data_.envIrradiance[i].w != w[i]) {
                data_.envIrradiance[i].w = w[i];
                changed = true;
            }
        }
        if (changed) dirty_ = true;
    }

    /** @brief Point at a baked reflection atlas (column 0 the sky); irradiance stays the ambient light's. */
    void setReflections(const glm::vec4& params, const glm::vec4* boxes, u32 count) {
        data_.envParams = params;
        data_.reflParams.x = static_cast<f32>(count) + 1.0f;
        for (u32 i = 0; i < count * 2 && i < 2 * MAX_REFLECTION_PROBES; ++i) {
            data_.reflBox[i] = boxes[i];
        }
        dirty_ = true;
    }

    /// How baked reflection columns are shown this frame: their brightness and the colour they keep.
    void setReflectionTone(f32 scale, f32 saturation) {
        data_.reflParams.y = scale;
        data_.reflParams.z = saturation;
        dirty_ = true;
    }

    /// What baked indirect light is multiplied by this frame: the day's or the weather's say on a bake of one moment.
    /** @brief Keep only direct light, or everything but lights, for split lighting views. */
    void isolate(bool direct) {
        if (direct) {
            data_.ambient = glm::vec4(0.0f, 0.0f, 0.0f, data_.ambient.w);
            data_.ambientGround = glm::vec4(0.0f);
            for (auto& c : data_.envIrradiance) c = glm::vec4(0.0f);
            data_.envTint = glm::vec4(0.0f);
            data_.reflParams.y = 0.0f;
            data_.bakedTint = glm::vec4(0.0f);
        } else {
            count_ = 0;
            tiledCount_ = 0;
            gridLights_.clear();
            data_.ambient.w = 0.0f;
            data_.tileInfo.x = 0.0f;
        }
        dirty_ = true;
    }

    void setBakedTint(const glm::vec3& tint) {
        data_.bakedTint = glm::vec4(tint, 1.0f);
        dirty_ = true;
    }

    /// Gives light @p slot a channel of the frame's 2D shadow mask, and says the mask
    /// exists. A slot nobody names keeps the -1 it was collected with, which is a light
    /// that lights without shadowing.
    void setLightShadow2DChannel(u32 slot, u32 channel) {
        if (slot >= count_ || channel >= MAX_SHADOW_2D_LIGHTS) return;
        data_.lights[slot].shadowMap.w = static_cast<f32>(channel);
        dirty_ = true;
    }

    /// The same for the @p index'th light of the tiled list, the ones past the loop's sixteen.
    void setTiledLightShadow2DChannel(u32 index, u32 channel) {
        if (index >= tiledCount_ || channel >= MAX_SHADOW_2D_LIGHTS) return;
        (grid_ ? gridLights_[index] : data_.tiledLights[index]).shadowMap.w = static_cast<f32>(channel);
        dirty_ = true;
    }

    /// Gives light @p slot a channel of the frame's shape mask. A slot nobody names
    /// keeps -1, which is a light with no shape of its own — it lights a full circle.
    void setLightShape2DChannel(u32 slot, u32 channel) {
        if (slot >= count_ || channel >= MAX_SHAPE_2D_LIGHTS) return;
        data_.lights[slot].falloff.w = static_cast<f32>(channel);
        dirty_ = true;
    }

    /// Where the camera about to draw sits inside the masks (xy = low corner, zw = size,
    /// as fractions of one). A zero size says the frame has none; set per camera,
    /// because two cameras read two different parts of one screen-space target.
    void setMask2DRect(const glm::vec4& rect) {
        data_.mask2DRect = rect;
        dirty_ = true;
    }

    /// What a flat surface multiplies the frame's gathered 2D light by (u_radiance2D), 0 = none to read this frame, and how far
    /// past the view that light was gathered, as a share of the view on each side.
    void setRadiance2D(f32 intensity, f32 margin) {
        if (data_.reflParams.w == intensity && data_.ambientGround.w == margin) return;
        data_.reflParams.w = intensity;
        data_.ambientGround.w = margin;
        dirty_ = true;
    }

    void setWaterSun(const glm::vec4& rect, const glm::vec4& depth, const glm::vec4& sun, const glm::vec4& patternPhase) {
        if (data_.waterRect == rect && data_.waterDepth == depth && data_.waterSun == sun
            && data_.waterPatternPhase == patternPhase) return;
        data_.waterRect = rect;
        data_.waterDepth = depth;
        data_.waterSun = sun;
        data_.waterPatternPhase = patternPhase;
        dirty_ = true;
    }

    /// Uploads the mirror (when dirty) and binds it at LIGHT_CONSTANTS_BINDING. Called once per
    /// frame in flush(); the binding persists, only the contents change. No-op without a device.
    void uploadAndBind();

    /// Frees the GPU UBO. Call while the device is still valid (RenderContext::shutdown).
    void free();

    u32 count() const { return count_; }
    const LightConstants& data() const { return data_; }

private:
    LightConstants data_{};
    u32 count_ = 0;
    u32 tiledCount_ = 0;
    /// The lights past the loop's where a kernel sorts them, in the order they were added, and which of them a lightmap holds.
    std::vector<GpuLight> gridLights_;
    std::array<u32, MAX_GRID_LIGHTS / 32> gridBaked_{};
    LightGridBuffers gridBuffers_;
    bool grid_ = false;
    bool marked_ = false;
    u32 loopTileBits_ = 0;
    u32 loopTileBits3D_ = 0;
    bool hasEnvironment_ = false;
    BufferHandle ubo_ = BufferHandle::Invalid;
    bool dirty_ = true;
    GfxDevice* device_ = nullptr;
};

}  // namespace esengine
