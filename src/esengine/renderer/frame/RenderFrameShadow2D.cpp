// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The 2D shadow mask: what each occluder edge hides from each light.
 *
 *        The shadow is drawn rather than solved per pixel: one screen-sized
 *        mask, a channel per casting light, and the geometry each edge hides
 *        rasterised into it. So the occluder count is a vertex count rather than
 *        a shader constant, and a Lit fragment pays one read whatever it is.
 */
#include "./RenderFrame.hpp"
#include "../../core/Log.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/ShadowCaster2D.hpp"
#include "../../ecs/components/Light.hpp"
#include "../RenderTypePlugin.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../store/ShadowChannels2D.hpp"
#ifdef ES_ENABLE_TILEMAP
#include "../../ecs/components/TilemapLayer.hpp"
#include "../../tilemap/TilemapWorlds.hpp"
#include <cstring>
#include <map>
#endif

#include <algorithm>
#include <cmath>

namespace esengine {

namespace {

/// Floats one mask vertex carries: position, how much light survives, and the
/// one-hot channel of the light it was cast from.
constexpr u32 kShadow2DFloats = 7;

/// Floats one shape-mask vertex carries: position, the cookie's uv, and the one-hot
/// channel of the light it belongs to.
constexpr u32 kShape2DFloats = 8;


/// How far past a light's own reach a shadow is extruded. A shadow that stopped
/// exactly at the reach would end in a visible edge where the light already
/// contributes nothing, so it is carried past the point of being looked at.
constexpr f32 kShadow2DOvershoot = 1.25f;

}  // namespace

void RenderFrame::collectShadow2D(ecs::Registry& registry) {
    shadow_points_2d_.clear();
    shadow_rings_2d_.clear();
    shadow_2d_lights_.clear();
    shadow_2d_unplaced_ = 0;
    shadow_2d_wanted_ = 0;
    for (Shadow2DMask& mask : shadow_2d_masks_) {
        mask.resource = rg::kNoResource;
        mask.textureId = 0;
    }
    context_.lights().setMask2DRect(glm::vec4(0.0f));

    auto casters = registry.activeView<ecs::Transform, ecs::ShadowCaster2D>();
    for (auto entity : casters) {
        const auto& caster = casters.get<ecs::ShadowCaster2D>(entity);
        if (!caster.enabled) continue;
        auto& transform = casters.get<ecs::Transform>(entity);
        transform.ensureDecomposed();
        const glm::vec3 p = rebased(transform.worldPosition);
        // The shape turns with the entity, the way a collider on it does — a wall laid
        // at an angle casts the shadow of a wall at that angle. Its SIZE is its own,
        // also like a collider's: scaling the entity does not resize the occluder.
        const glm::vec2 turn = flatTurnZ(transform.worldRotation);
        const auto place = [&](f32 lx, f32 ly) {
            return glm::vec2{p.x + lx * turn.x - ly * turn.y, p.y + lx * turn.y + ly * turn.x};
        };
        // An outline of its own, or the box. Two points enclose nothing, so a path
        // short of a triangle is not a shape and the box stands.
        if (caster.path.size() >= 3) {
            shadow_rings_2d_.push_back({static_cast<u32>(shadow_points_2d_.size()),
                                        static_cast<u32>(caster.path.size())});
            shadow_rings_2d_.back().selfShadow = caster.selfShadow;
            for (const glm::vec2& local : caster.path) {
                shadow_points_2d_.push_back(place(local.x, local.y));
            }
            continue;
        }
        const f32 hx = caster.size.x * 0.5f;
        const f32 hy = caster.size.y * 0.5f;
        if (hx <= 0.0f || hy <= 0.0f) continue;
        shadow_rings_2d_.push_back({static_cast<u32>(shadow_points_2d_.size()), 4});
        shadow_rings_2d_.back().selfShadow = caster.selfShadow;
        shadow_points_2d_.push_back(place(-hx, -hy));
        shadow_points_2d_.push_back(place(hx, -hy));
        shadow_points_2d_.push_back(place(hx, hy));
        shadow_points_2d_.push_back(place(-hx, hy));
    }
    collectTileShadows2D(registry);
    if (shadow_rings_2d_.empty()) return;

    for (ShadowRing2D& ring : shadow_rings_2d_) {
        const glm::vec2* pts = shadow_points_2d_.data() + ring.first;
        glm::vec2 centre{0.0f};
        for (u32 i = 0; i < ring.count; ++i) centre += pts[i];
        centre /= static_cast<f32>(ring.count);
        f32 radius = 0.0f;
        f32 twiceArea = 0.0f;
        for (u32 i = 0; i < ring.count; ++i) {
            radius = std::max(radius, glm::distance(pts[i], centre));
            const glm::vec2& a = pts[i];
            const glm::vec2& b = pts[(i + 1) % ring.count];
            twiceArea += a.x * b.y - a.y * b.x;
        }
        ring.centre = centre;
        ring.radius = radius;
        ring.winding = twiceArea < 0.0f ? -1.0f : 1.0f;
    }

    // The lights that cast. The collect already ordered the light array by what the cap sorted on, so taking them in slot order takes the
    // brightest first, the loop's sixteen and then the tiled list; the mask's channels are shared by lights that cannot meet (see
    // ShadowChannels2D.hpp). A second mask doubles them, and takes the shape mask's texture unit: a frame with a cookie keeps the first four.
    const LightConstants& lights = context_.lights().data();
    std::vector<ShadowMaskLight> masks;
    const auto consider = [&](const GpuLight& light, u32 slot, bool tiled) {
        if (light.color.a <= 0.0f) return;
        const f32 type = light.posDir.z;
        Shadow2DLight entry;
        entry.slot = slot;
        entry.tiled = tiled;
        entry.softness = light.shadow.x;
        if (type < 0.5f || type > 1.5f) {
            entry.pos = glm::vec2(light.posDir.x, light.posDir.y);
            entry.reach = light.posDir.w;
        } else {
            // A sun: its rays are parallel, so what a shadow needs is the direction they
            // travel and how far the author let one march. Zero distance is a sun that
            // casts none, which is the default.
            const glm::vec2 aim(light.posDir.x, light.posDir.y);
            if (light.shadow.y <= 0.0f || glm::dot(aim, aim) < 1e-8f) return;
            entry.directional = true;
            entry.dir = glm::normalize(aim);
            entry.reach = light.shadow.y;
        }
        if (entry.reach <= 0.0f) return;

        ShadowMaskLight mask;
        mask.pos = entry.pos;
        if (entry.directional) {
            mask.everywhere = true;
        } else {
            // Where its geometry can land: the furthest of the occluders it sees, plus how far a shadow is carried past them. A light
            // that sees none draws nothing and has no shadow to read, so it takes no channel.
            f32 furthest = -1.0f;
            for (const ShadowRing2D& ring : shadow_rings_2d_) {
                const f32 d = glm::distance(ring.centre, entry.pos);
                if (d > entry.reach + entry.softness + ring.radius) continue;
                furthest = std::max(furthest, d + ring.radius + entry.softness);
            }
            if (furthest < 0.0f) return;
            mask.read = entry.reach;
            mask.write = furthest + entry.reach * kShadow2DOvershoot;
        }
        shadow_2d_lights_.push_back(entry);
        masks.push_back(mask);
    };
    for (u32 slot = 0; slot < context_.lights().count(); ++slot) consider(lights.lights[slot], slot, false);
    for (u32 index = 0; index < context_.lights().tiledCount(); ++index) consider(lights.tiledLights[index], index, true);
    if (shadow_2d_lights_.empty()) {
        shadow_rings_2d_.clear();
        shadow_points_2d_.clear();
        return;
    }

    std::vector<i32> channels(masks.size(), -1);
    const u32 channelCap = hasShape2DLight(registry) ? SHADOW_2D_MASK_CHANNELS : MAX_SHADOW_2D_LIGHTS;
    const u32 dropped = assignShadowChannels(masks.data(), static_cast<u32>(masks.size()), channelCap, channels.data());
    // A light that found no free channel still lights the scene; it only casts no 2D shadow. Kept in order, so what stays is the brightest.
    usize kept = 0;
    for (usize i = 0; i < shadow_2d_lights_.size(); ++i) {
        if (channels[i] < 0) continue;
        shadow_2d_lights_[kept] = shadow_2d_lights_[i];
        shadow_2d_lights_[kept].channel = static_cast<u32>(channels[i]);
        ++kept;
    }
    shadow_2d_lights_.resize(kept);
    shadow_2d_unplaced_ = dropped;
    if (shadow_2d_lights_.empty()) {
        shadow_rings_2d_.clear();
        shadow_points_2d_.clear();
        return;
    }

    bool second = false;
    for (const Shadow2DLight& light : shadow_2d_lights_) {
        if (light.tiled) context_.lights().setTiledLightShadow2DChannel(light.slot, light.channel);
        else context_.lights().setLightShadow2DChannel(light.slot, light.channel);
        if (light.channel >= SHADOW_2D_MASK_CHANNELS) second = true;
    }

    // Layers of the frame's screen array, made once the shape collect has said whether layer 1 is its (prepareFrameScreen).
    shadow_2d_wanted_ = second ? 2u : 1u;
}

// The frame's screen layers. See prepareFrameScreen in RenderFrame.hpp.

namespace {
/// Frames an array may go undrawn at its size before it is freed: a camera that draws at a size now and then keeps it.
constexpr u64 kFrameScreenIdleFrames = 120;
}  // namespace

void RenderFrame::prepareFrameScreen() {
    ++frame_screen_clock_;
    frame_screen_ = -1;
    screen_ao_lit_ = false;
    // Layer 1 is the shape mask's, or the second shadow mask's in a frame with no cookie (the shader reads it either way).
    const u32 maskLayers = (shape_2d_wanted_ || shadow_2d_wanted_ > 1) ? 2u : (shadow_2d_wanted_ > 0 ? 1u : 0u);
    // The scene's ambient occlusion after the masks, where it can be worked out before the scene is lit: an occlusion effect in the
    // chain, and a depth prepass to work it out from. Whether this camera's scene takes it is settled with its passes.
    bool aoWanted = false;
#ifdef ES_ENABLE_POSTPROCESS
    aoWanted = depth_prepass_ && postEngaged() && post_process_->lightingAOWanted();
#endif
    screen_ao_layer_ = aoWanted ? static_cast<i32>(maskLayers) : -1;
    const u32 layers = maskLayers + (aoWanted ? 1u : 0u);
    if (layers > 0 && width_ > 0 && height_ > 0) {
        i32 found = -1;
        for (usize i = 0; i < frame_screen_arrays_.size(); ++i) {
            const auto& a = frame_screen_arrays_[i];
            if (a.width == width_ && a.height == height_ && a.layers >= layers) { found = static_cast<i32>(i); break; }
        }
        if (found < 0) {
            // A smaller array at this size is replaced, not kept beside the bigger one.
            for (usize i = 0; i < frame_screen_arrays_.size(); ++i) {
                auto& a = frame_screen_arrays_[i];
                if (a.width != width_ || a.height != height_) continue;
                for (FramebufferHandle t : a.targets) device_.deleteFramebuffer(t);
                device_.deleteTexture(a.texture);
                frame_screen_arrays_.erase(frame_screen_arrays_.begin() + static_cast<std::ptrdiff_t>(i));
                break;
            }
            FrameScreenArray a;
            TextureDesc desc;
            desc.width = width_;
            desc.height = height_;
            desc.layers = layers;
            desc.array = true;
            desc.format = GfxPixelFormat::RGBA8;
            // Read texel for texel (a fragment reads the one under it), so the filter never blends a neighbour's shadow in.
            desc.minFilter = TextureFilter::Nearest;
            desc.magFilter = TextureFilter::Nearest;
            a.texture = device_.createTexture(desc, GfxContent::transient(), nullptr);
            a.width = width_;
            a.height = height_;
            a.layers = layers;
            for (u32 layer = 0; layer < layers && a.texture != TextureHandle::Invalid; ++layer) {
                FramebufferDesc fb;
                fb.color0 = a.texture;
                fb.color0Layer = layer;
                fb.width = width_;
                fb.height = height_;
                a.targets.push_back(device_.createFramebuffer(fb));
            }
            if (a.texture != TextureHandle::Invalid && a.targets.size() == layers) {
                frame_screen_arrays_.push_back(std::move(a));
                found = static_cast<i32>(frame_screen_arrays_.size() - 1);
            } else {
                for (FramebufferHandle t : a.targets) device_.deleteFramebuffer(t);
                if (a.texture != TextureHandle::Invalid) device_.deleteTexture(a.texture);
                ES_LOG_ERROR("RenderFrame: no {}x{} screen layer array; 2D shadows and light shapes are off this frame", width_, height_);
            }
        }
        if (found >= 0) {
            frame_screen_ = found;
            frame_screen_arrays_[static_cast<usize>(found)].lastUsed = frame_screen_clock_;
        }
    }
    for (usize i = frame_screen_arrays_.size(); i-- > 0;) {
        auto& a = frame_screen_arrays_[i];
        if (static_cast<i32>(i) == frame_screen_ || frame_screen_clock_ - a.lastUsed < kFrameScreenIdleFrames) continue;
        for (FramebufferHandle t : a.targets) device_.deleteFramebuffer(t);
        device_.deleteTexture(a.texture);
        frame_screen_arrays_.erase(frame_screen_arrays_.begin() + static_cast<std::ptrdiff_t>(i));
        if (frame_screen_ > static_cast<i32>(i)) --frame_screen_;
    }
    if (frame_screen_ < 0) {
        shadow_2d_wanted_ = 0;
        shape_2d_wanted_ = false;
        screen_ao_layer_ = -1;
        return;
    }
    if (shadow_2d_wanted_ > 0) shadow_2d_masks_[0].resource = frameScreenLayer(0);
    if (shape_2d_wanted_) shape_2d_resource_ = frameScreenLayer(1);
    else if (shadow_2d_wanted_ > 1) shadow_2d_masks_[1].resource = frameScreenLayer(1);
}

rg::ResourceId RenderFrame::frameScreenLayer(u32 layer) {
    if (frame_screen_ < 0) return rg::kNoResource;
    const auto& a = frame_screen_arrays_[static_cast<usize>(frame_screen_)];
    if (layer >= a.targets.size()) return rg::kNoResource;
    // Read back whole, as the array: what a lit draw binds is the texture behind any of its layers.
    return graph_.importTarget(a.targets[layer], a.width, a.height, /*output=*/false, a.texture);
}

void RenderFrame::releaseFrameScreen() {
    for (auto& a : frame_screen_arrays_) {
        for (FramebufferHandle t : a.targets) device_.deleteFramebuffer(t);
        device_.deleteTexture(a.texture);
    }
    frame_screen_arrays_.clear();
    frame_screen_ = -1;
}

TextureHandle RenderFrame::frameScreenTexture() {
    if (frame_screen_ >= 0 && (shadow2DActive() || shape2DActive() || screen_ao_lit_)) {
        return frame_screen_arrays_[static_cast<usize>(frame_screen_)].texture;
    }
    return TextureHandle::Invalid;
}

void RenderFrame::releaseShadow2DResources() {
    for (Shadow2DMask& mask : shadow_2d_masks_) {
        if (mask.vbo != BufferHandle::Invalid) device_.deleteBuffer(mask.vbo);
        mask.vbo = BufferHandle::Invalid;
        mask.vboBytes = 0;
        mask.uploaded = false;
        mask.built = false;
    }
    if (shadow_2d_layout_ != VertexLayoutHandle::Invalid) device_.deleteVertexLayout(shadow_2d_layout_);
    shadow_2d_layout_ = VertexLayoutHandle::Invalid;
}

bool RenderFrame::ensureShadow2DShader() {
    if (shadow_2d_shader_.isValid()) return true;
    if (shadow_2d_shader_tried_) return false;
    shadow_2d_shader_tried_ = true;

    auto& resources = resource_manager_;
    const auto target = resources.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::SHADOW2D);
    shadow_2d_shader_ = resources.createShader(
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", {}, target),
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", {}, target),
        /*rewriteLoose=*/false, resources.preferredShaderLanguage());
    if (!shadow_2d_shader_.isValid()) {
        ES_LOG_ERROR("RenderFrame: no 2D shadow shader; 2D shadows are off this run");
        return false;
    }

    VertexLayoutDesc layout;
    layout.attributeCount = 3;
    layout.strides[0] = kShadow2DFloats * sizeof(f32);
    layout.attributes[0] = {0, 2, GfxDataType::Float, false, 0, 0};
    layout.attributes[1] = {1, 1, GfxDataType::Float, false, 2 * sizeof(f32), 0};
    layout.attributes[2] = {2, 4, GfxDataType::Float, false, 3 * sizeof(f32), 0};
    shadow_2d_layout_ = device_.createVertexLayout(layout);
    return shadow_2d_layout_ != VertexLayoutHandle::Invalid;
}

namespace {

/// The z of the cross product of two plane vectors — which side one turns to.
inline f32 cross2(const glm::vec2& a, const glm::vec2& b) {
    return a.x * b.y - a.y * b.x;
}

/// A unit vector at right angles to @p v; (1,0) where there is no direction to turn.
inline glm::vec2 perpendicularTo(const glm::vec2& v) {
    const f32 len = std::sqrt(v.x * v.x + v.y * v.y);
    if (len < 1e-6f) return {1.0f, 0.0f};
    return {-v.y / len, v.x / len};
}

/// Where a point lands once it is pushed away from @p from as far as @p reach.
inline glm::vec2 extrude(const glm::vec2& p, const glm::vec2& from, f32 reach) {
    const glm::vec2 d = p - from;
    const f32 len = std::sqrt(d.x * d.x + d.y * d.y);
    if (len < 1e-6f) return p;
    return p + d * (reach * kShadow2DOvershoot / len);
}

}  // namespace

#ifdef ES_ENABLE_TILEMAP
namespace {

/// Whether a layer's cell holds a tile (and lies inside a finite layer's bounds).
bool tilePainted(const tilemap::TilemapSystem::LayerData& layer, i32 tx, i32 ty) {
    const i32 n = static_cast<i32>(tilemap::CHUNK_SIZE);
    const auto floorDiv = [](i32 a, i32 b) { return a >= 0 ? a / b : -((-a + b - 1) / b); };
    if (!layer.infinite && (tx < 0 || ty < 0 || static_cast<u32>(tx) >= layer.width || static_cast<u32>(ty) >= layer.height)) {
        return false;
    }
    const auto it = layer.chunks.find({floorDiv(tx, n), floorDiv(ty, n)});
    if (it == layer.chunks.end()) return false;
    const i32 lx = tx - it->first.x * n;
    const i32 ly = ty - it->first.y * n;
    return (it->second.tiles[ly * n + lx] & tilemap::TILE_ID_MASK) != tilemap::EMPTY_TILE;
}

/// The edges between a layer's painted cells and empty ones, in its own units (an orthogonal grid: cell (x, y) spans x to x + 1
/// across and -y - 1 to -y down, in cells), as point pairs whose right-hand side is the empty cell. Sides along one line merge.
void tileBoundaryEdges(const tilemap::TilemapSystem::LayerData& layer, std::vector<glm::vec2>& out) {
    out.clear();
    const i32 n = static_cast<i32>(tilemap::CHUNK_SIZE);
    const auto painted = [&](i32 tx, i32 ty) { return tilePainted(layer, tx, ty); };
    // Open sides by (facing: 0 up, 1 down, 2 left, 3 right; the row or column they lie on), each holding where along it they are.
    std::map<std::pair<i32, i32>, std::vector<i32>> sides;
    for (const auto& [coord, chunk] : layer.chunks) {
        for (i32 ly = 0; ly < n; ++ly) {
            for (i32 lx = 0; lx < n; ++lx) {
                const i32 tx = coord.x * n + lx;
                const i32 ty = coord.y * n + ly;
                if (!painted(tx, ty)) continue;
                if (!painted(tx, ty - 1)) sides[{0, ty}].push_back(tx);
                if (!painted(tx, ty + 1)) sides[{1, ty}].push_back(tx);
                if (!painted(tx - 1, ty)) sides[{2, tx}].push_back(ty);
                if (!painted(tx + 1, ty)) sides[{3, tx}].push_back(ty);
            }
        }
    }
    const f32 w = layer.tile_width;
    const f32 h = layer.tile_height;
    for (auto& [key, along] : sides) {
        std::sort(along.begin(), along.end());
        for (usize i = 0; i < along.size();) {
            usize j = i;
            while (j + 1 < along.size() && along[j + 1] == along[j] + 1) ++j;
            const f32 lo = static_cast<f32>(along[i]);
            const f32 hi = static_cast<f32>(along[j] + 1);
            const f32 line = static_cast<f32>(key.second);
            // Ordered so the empty side is on the right (the outside a back-edge test reads).
            switch (key.first) {
                case 0: out.push_back({hi * w, -line * h}); out.push_back({lo * w, -line * h}); break;
                case 1: out.push_back({lo * w, -(line + 1.0f) * h}); out.push_back({hi * w, -(line + 1.0f) * h}); break;
                case 2: out.push_back({line * w, -lo * h}); out.push_back({line * w, -hi * h}); break;
                default: out.push_back({(line + 1.0f) * w, -hi * h}); out.push_back({(line + 1.0f) * w, -lo * h}); break;
            }
            i = j + 1;
        }
    }
}

/// A layer's painted cells as triangles in its own units, an orthogonal layer's merged greedily within each chunk: a run along
/// a row, grown down while the rows below are painted as far, two triangles to the rectangle.
void tileCellRects(const tilemap::TilemapSystem::LayerData& layer, std::vector<glm::vec2>& out) {
    out.clear();
    const i32 n = static_cast<i32>(tilemap::CHUNK_SIZE);
    const f32 w = layer.tile_width;
    const f32 h = layer.tile_height;
    for (const auto& [coord, chunk] : layer.chunks) {
        bool open[tilemap::CHUNK_SIZE * tilemap::CHUNK_SIZE];
        for (i32 ly = 0; ly < n; ++ly) {
            for (i32 lx = 0; lx < n; ++lx) {
                const i32 tx = coord.x * n + lx;
                const i32 ty = coord.y * n + ly;
                const bool inside = layer.infinite
                    || (tx >= 0 && ty >= 0 && static_cast<u32>(tx) < layer.width && static_cast<u32>(ty) < layer.height);
                open[ly * n + lx] = inside && (chunk.tiles[ly * n + lx] & tilemap::TILE_ID_MASK) != tilemap::EMPTY_TILE;
            }
        }
        for (i32 ly = 0; ly < n; ++ly) {
            for (i32 lx = 0; lx < n; ++lx) {
                if (!open[ly * n + lx]) continue;
                i32 across = 1;
                while (lx + across < n && open[ly * n + lx + across]) ++across;
                i32 down = 1;
                for (; ly + down < n; ++down) {
                    bool full = true;
                    for (i32 k = 0; k < across && full; ++k) full = open[(ly + down) * n + lx + k];
                    if (!full) break;
                }
                for (i32 dy = 0; dy < down; ++dy) {
                    for (i32 k = 0; k < across; ++k) open[(ly + dy) * n + lx + k] = false;
                }
                const f32 tx = static_cast<f32>(coord.x * n + lx);
                const f32 ty = static_cast<f32>(coord.y * n + ly);
                const glm::vec2 lo{tx * w, -(ty + static_cast<f32>(down)) * h};
                const glm::vec2 hi{(tx + static_cast<f32>(across)) * w, -ty * h};
                out.insert(out.end(), {lo, {hi.x, lo.y}, hi, lo, hi, {lo.x, hi.y}});
            }
        }
    }
}

/// A grid other than an orthogonal one (isometric, staggered, hexagonal): each painted cell's outline (TileGrid::corners) as
/// triangles into @p fill, and each of its sides whose neighbour across (the cell just past the side's middle) is empty into
/// @p edges, ordered so the empty side is on the right. Its own units, as the tiles are drawn.
void tileCellShapes(const tilemap::TilemapSystem::LayerData& layer, std::vector<glm::vec2>& edges, std::vector<glm::vec2>& fill) {
    edges.clear();
    fill.clear();
    const i32 n = static_cast<i32>(tilemap::CHUNK_SIZE);
    const tilemap::TileGrid grid = layer.grid();
    glm::vec2 corners[6];
    const u32 count = grid.corners(corners);
    const f32 reach = 0.25f * std::min(layer.tile_width, layer.tile_height);
    for (const auto& [coord, chunk] : layer.chunks) {
        for (i32 ly = 0; ly < n; ++ly) {
            for (i32 lx = 0; lx < n; ++lx) {
                const i32 tx = coord.x * n + lx;
                const i32 ty = coord.y * n + ly;
                if (!tilePainted(layer, tx, ty)) continue;
                const glm::vec2 c = grid.center(tx, ty);
                for (u32 i = 1; i + 1 < count; ++i) fill.insert(fill.end(), {c + corners[0], c + corners[i], c + corners[i + 1]});
                for (u32 i = 0; i < count; ++i) {
                    const glm::vec2 a = c + corners[i];
                    const glm::vec2 b = c + corners[(i + 1) % count];
                    const glm::vec2 out = glm::vec2(b.y - a.y, a.x - b.x);
                    const f32 len = std::sqrt(out.x * out.x + out.y * out.y);
                    if (len < 1e-6f) continue;
                    const glm::ivec2 across = grid.cellAt((a.x + b.x) * 0.5f + out.x / len * reach, (a.y + b.y) * 0.5f + out.y / len * reach);
                    if ((across.x != tx || across.y != ty) && tilePainted(layer, across.x, across.y)) continue;
                    edges.push_back(a);
                    edges.push_back(b);
                }
            }
        }
    }
}

}  // namespace
#endif

void RenderFrame::collectTileShadows2D(ecs::Registry& registry) {
#ifdef ES_ENABLE_TILEMAP
    if (!tilemap_worlds_) return;
    auto system = tilemap_worlds_->forRender(registry);
    if (!system) return;
    const u64 world = static_cast<u64>(registry.instanceId()) << 32;
    // This registry's layers only: another world drawn this frame keeps what it built.
    const auto ours = [world](u64 key) { return (key & ~0xFFFFFFFFull) == world; };
    for (auto& [key, edges] : tile_shadow_edges_2d_) {
        if (ours(key)) edges.seen = false;
    }
    for (const auto& [entity, layer] : system->allLayers()) {
        const auto* comp = registry.tryGet<ecs::TilemapLayer>(entity);
        if (!comp || !comp->castShadows) continue;
        auto& edges = tile_shadow_edges_2d_[world | static_cast<u32>(entity)];
        edges.seen = true;
        const glm::vec2 cell{layer.tile_width, layer.tile_height};
        if (!edges.built || edges.generation != layer.generation || edges.revision != layer.edit_revision
            || edges.erased != layer.chunks_erased || edges.cell != cell) {
            if (layer.grid_type == tilemap::GridType::Orthogonal) {
                tileBoundaryEdges(layer, edges.points);
                tileCellRects(layer, edges.fill);
            } else {
                tileCellShapes(layer, edges.points, edges.fill);
            }
            edges.generation = layer.generation;
            edges.revision = layer.edit_revision;
            edges.erased = layer.chunks_erased;
            edges.cell = cell;
            edges.built = true;
        }
        // Placed as the tiles are drawn: the layer's origin entity, turned with it, and its own offset (no parallax).
        const Entity origin = layer.origin_entity != INVALID_ENTITY ? layer.origin_entity : entity;
        auto* transform = registry.tryGet<ecs::Transform>(origin);
        edges.placed = transform != nullptr;
        if (!transform) continue;
        transform->ensureDecomposed();
        const glm::vec3 p = rebased(transform->worldPosition);
        const glm::vec2 turn = flatTurnZ(transform->worldRotation);
        const glm::vec2 offset = comp->originOffset;
        edges.origin = p;
        edges.turn = turn;
        edges.offset = offset;
        for (usize i = 0; i + 1 < edges.points.size(); i += 2) {
            shadow_rings_2d_.push_back({static_cast<u32>(shadow_points_2d_.size()), 2});
            ShadowRing2D& ring = shadow_rings_2d_.back();
            ring.selfShadow = false;
            ring.open = true;
            for (usize k = i; k < i + 2; ++k) {
                const glm::vec2 local = edges.points[k] + offset;
                shadow_points_2d_.push_back({p.x + local.x * turn.x - local.y * turn.y, p.y + local.x * turn.y + local.y * turn.x});
            }
        }
    }
    std::erase_if(tile_shadow_edges_2d_, [&](const auto& entry) { return ours(entry.first) && !entry.second.seen; });
#else
    (void)registry;
#endif
}

bool RenderFrame::buildShadow2DGeometry(u32 maskIndex) {
    ES_PROFILE_SCOPE("render.shadow2d.geometry");
    Shadow2DMask& mask = shadow_2d_masks_[maskIndex];
    std::vector<f32>* out = nullptr;

    auto vertex = [&out](const glm::vec2& p, f32 shadow, u32 channel) {
        std::vector<f32>& vertices = *out;
        vertices.push_back(p.x);
        vertices.push_back(p.y);
        vertices.push_back(shadow);
        for (u32 c = 0; c < 4; ++c) {
            vertices.push_back(c == channel ? 1.0f : 0.0f);
        }
    };
    auto triangle = [&vertex](const glm::vec2& a, f32 sa, const glm::vec2& b, f32 sb,
                              const glm::vec2& c, f32 sc, u32 channel) {
        vertex(a, sa, channel);
        vertex(b, sb, channel);
        vertex(c, sc, channel);
    };

    // One light's shadows, every shape it reaches.
    const auto emitLight = [&](const Shadow2DLight& light) {
        const u32 channel = light.channel % SHADOW_2D_MASK_CHANNELS;
        // A source with width is sampled across, each sample throwing its silhouette at its own share; the shares add, which is the
        // soft edge. A penumbra made of samples IS banded: sixteen is where the bands stop reading as rays from the corner that threw them.
        const u32 samples = light.softness > 1e-4f ? shadow_2d_soft_samples_ : 1u;
        const f32 share = 1.0f / static_cast<f32>(samples);
        // How far a sample sits from the middle of the source, in -1..1.
        const auto offsetOf = [samples](u32 s) {
            if (samples <= 1) return 0.0f;
            return (static_cast<f32>(s) + 0.5f) / static_cast<f32>(samples) * 2.0f - 1.0f;
        };
        // A shape that is not in its own shadow throws it from each edge whose outside faces along the rays (`away`), to where
        // that edge lands (`land`): the shadow then starts behind the shape, and what lies inside it is lit.
        const auto throwBackEdges = [&](const ShadowRing2D& ring, const glm::vec2* pts, auto&& away, auto&& land) {
            for (u32 i = 0; i < (ring.open ? ring.count - 1 : ring.count); ++i) {
                const glm::vec2& a = pts[i];
                const glm::vec2& b = pts[(i + 1) % ring.count];
                const glm::vec2 outward = glm::vec2(b.y - a.y, a.x - b.x) * ring.winding;
                if (!away(outward, (a + b) * 0.5f)) continue;
                triangle(a, share, b, share, land(b), share, channel);
                triangle(a, share, land(b), share, land(a), share, channel);
            }
        };

        for (const ShadowRing2D& ring : shadow_rings_2d_) {
            const glm::vec2* pts = shadow_points_2d_.data() + ring.first;
            const glm::vec2 centre = ring.centre;

            // Past a light's own reach it contributes nothing, so an occluder out there has no shadow
            // to draw. The same test bounds where this light's channel is written (collectShadow2D).
            if (!light.directional
                && glm::distance(centre, light.pos) > light.reach + light.softness + ring.radius) {
                continue;
            }

            for (u32 s = 0; s < samples; ++s) {
                const f32 t = offsetOf(s);
                if (light.directional) {
                    // Parallel rays, so a source with width is an ANGLE rather than a
                    // place: the softness is how wide it is where its shadows end, and
                    // what a sample changes is the direction they all travel.
                    const f32 spread = (light.reach > 1e-6f) ? light.softness / light.reach : 0.0f;
                    const f32 angle = t * spread;
                    const glm::vec2 dir{
                        light.dir.x * std::cos(angle) - light.dir.y * std::sin(angle),
                        light.dir.x * std::sin(angle) + light.dir.y * std::cos(angle),
                    };
                    // The silhouette of parallel rays: the two points furthest apart
                    // across the way they travel.
                    const glm::vec2 across = perpendicularTo(dir);
                    u32 lo = 0;
                    u32 hi = 0;
                    for (u32 i = 1; i < ring.count; ++i) {
                        if (glm::dot(pts[i] - pts[lo], across) < 0.0f) lo = i;
                        if (glm::dot(pts[i] - pts[hi], across) > 0.0f) hi = i;
                    }
                    const glm::vec2 reach = dir * (light.reach * kShadow2DOvershoot);
                    if (!ring.selfShadow) {
                        throwBackEdges(ring, pts, [&](const glm::vec2& n, const glm::vec2&) { return glm::dot(n, dir) > 0.0f; },
                                       [&](const glm::vec2& p) { return p + reach; });
                        continue;
                    }
                    triangle(pts[lo], share, pts[hi], share, pts[hi] + reach, share, channel);
                    triangle(pts[lo], share, pts[hi] + reach, share, pts[lo] + reach, share, channel);
                    continue;
                }

                // The source is a disc, so it is sampled across the diameter square to
                // what it is lighting — the direction its width actually widens.
                const glm::vec2 from =
                    light.pos + perpendicularTo(centre - light.pos) * (t * light.softness);
                // The silhouette from where this sample stands: the two points every
                // other point of the ring sits between, seen from here. A sample inside
                // the ring finds none and throws no shadow from it.
                u32 lo = 0;
                u32 hi = 0;
                for (u32 i = 1; i < ring.count; ++i) {
                    if (cross2(pts[lo] - from, pts[i] - from) < 0.0f) lo = i;
                    if (cross2(pts[hi] - from, pts[i] - from) > 0.0f) hi = i;
                }
                if (lo == hi) continue;
                if (!ring.selfShadow) {
                    throwBackEdges(ring, pts, [&](const glm::vec2& n, const glm::vec2& mid) { return glm::dot(n, mid - from) > 0.0f; },
                                   [&](const glm::vec2& p) { return extrude(p, from, light.reach); });
                    continue;
                }
                const glm::vec2 farLo = extrude(pts[lo], from, light.reach);
                const glm::vec2 farHi = extrude(pts[hi], from, light.reach);
                triangle(pts[lo], share, pts[hi], share, farHi, share, channel);
                triangle(pts[lo], share, farHi, share, farLo, share, channel);
            }
        }
    };

    // Each mask draws the lights whose channel it carries, as that channel of its own four.
    std::vector<Shadow2DLight>& mine = shadow_2d_mine_;
    mine.clear();
    for (const Shadow2DLight& light : shadow_2d_lights_) {
        if (light.channel / SHADOW_2D_MASK_CHANNELS == maskIndex) mine.push_back(light);
    }
    // The same shapes, points and samples as the vertices were built from: a light that is also the same keeps its geometry.
    const bool shapesHeld = mask.built && mask.builtSamples == shadow_2d_soft_samples_ && mask.builtRings == shadow_rings_2d_
        && mask.builtPoints.size() == shadow_points_2d_.size()
        && (shadow_points_2d_.empty()
            || std::memcmp(mask.builtPoints.data(), shadow_points_2d_.data(), shadow_points_2d_.size() * sizeof(glm::vec2)) == 0);
    if (shapesHeld && mine == mask.builtLights) {
        ES_PROFILE_COUNTER("render.shadow2d.lightsBuilt", 0);
        return false;
    }
    std::vector<f32>& next = mask.scratch;
    next.clear();
    // One silhouette is two triangles, and the worst case is every ring seen by every
    // sample of every light. Reserved once so the frame's growth is not a re-alloc.
    next.reserve(shadow_rings_2d_.size() * mine.size() * shadow_2d_soft_samples_ * 6 * kShadow2DFloats);
    out = &next;
    std::vector<std::pair<u32, u32>> ranges;
    ranges.reserve(mine.size());
    u32 built = 0;
    for (usize i = 0; i < mine.size(); ++i) {
        const u32 start = static_cast<u32>(next.size());
        if (shapesHeld && i < mask.builtLights.size() && mine[i] == mask.builtLights[i]) {
            const auto [from, count] = mask.builtRanges[i];
            next.insert(next.end(), mask.vertices.begin() + from, mask.vertices.begin() + from + count);
        } else {
            emitLight(mine[i]);
            ++built;
        }
        ranges.emplace_back(start, static_cast<u32>(next.size()) - start);
    }
    mask.vertices.swap(next);
    mask.builtRanges = std::move(ranges);
    mask.builtLights = mine;
    mask.builtRings = shadow_rings_2d_;
    mask.builtPoints = shadow_points_2d_;
    mask.builtSamples = shadow_2d_soft_samples_;
    mask.built = true;
    ES_PROFILE_COUNTER("render.shadow2d.lightsBuilt", built);
    return true;
}

void RenderFrame::declareShadow2DPass() {
    for (u32 i = 0; i < 2; ++i) {
        if (shadow_2d_masks_[i].resource == rg::kNoResource) continue;
        rg::PassDesc mask;
        mask.name = i == 0 ? "shadow-2d" : "shadow-2d-b";
        mask.write = shadow_2d_masks_[i].resource;
        mask.clear = true;
        // Zero is "nothing hides this light here" in all four channels, which is what a
        // frame whose geometry comes back empty has to read as.
        mask.clearColor[0] = mask.clearColor[1] = mask.clearColor[2] = 0.0f;
        mask.clearColor[3] = 0.0f;
        mask.execute = [this, i](const rg::PassContext&) { executeShadow2DPass(i); };
        graph_.addPass(std::move(mask));
    }
}

void RenderFrame::executeShadow2DPass(u32 maskIndex) {
    Shadow2DMask& mask = shadow_2d_masks_[maskIndex];
    if (mask.resource == rg::kNoResource) return;
    if (!ensureShadow2DShader()) return;

    ES_PROFILE_SCOPE("render.shadow2d");
    // Named before anything can return: a mask with no geometry is still cleared, and a light that holds one of its channels reads it.
    mask.textureId = static_cast<u32>(graph_.textureOf(mask.resource));
    const bool rebuilt = buildShadow2DGeometry(maskIndex);
    // What the mask cost, in the unit it is spent in: a shadow is triangles now, and
    // neither the count nor the occluders behind it shows in a pixel.
    ES_PROFILE_COUNTER("render.shadow2d.triangles",
                       static_cast<u32>(mask.vertices.size() / (kShadow2DFloats * 3)));
    ES_PROFILE_COUNTER("render.shadow2d.occluders", static_cast<u32>(shadow_rings_2d_.size()));
    ES_PROFILE_COUNTER("render.shadow2d.lights", static_cast<u32>(shadow_2d_lights_.size()));
    // Casting lights that found every channel held by one they overlap, and so cast no 2D shadow this frame.
    ES_PROFILE_COUNTER("render.shadow2d.unplaced", shadow_2d_unplaced_);
    if (mask.vertices.empty()) return;

    // One buffer per mask: the second mask's pass must not find the first's geometry overwritten before it runs.
    const u32 bytes = static_cast<u32>(mask.vertices.size() * sizeof(f32));
    if (mask.vbo == BufferHandle::Invalid || bytes > mask.vboBytes) {
        if (mask.vbo != BufferHandle::Invalid) device_.deleteBuffer(mask.vbo);
        mask.uploaded = false;
        // Grown in steps rather than to the exact size: the geometry follows how many
        // lights are moving, and a re-create every frame is a re-create every frame.
        mask.vboBytes = std::max(bytes * 2u, 4096u);
        mask.vbo = device_.createBuffer(
            {GfxBufferUsage::Vertex, mask.vboBytes, /*dynamic=*/true}, GfxContent::transient(), nullptr);
        if (mask.vbo == BufferHandle::Invalid) return;
    }
    // Geometry the buffer already holds, on the device it was written to, is not written again.
    const u64 generation = device_.deviceGeneration();
    if (rebuilt || !mask.uploaded || mask.uploadedOn != generation) {
        device_.updateBuffer(mask.vbo, 0, mask.vertices.data(), bytes);
        mask.uploaded = true;
        mask.uploadedOn = generation;
    }

    Shader* shader = resource_manager_.getShader(shadow_2d_shader_);
    if (!shader) return;

    PipelineDesc desc{};
    desc.program = shader->handle();
    desc.vertexLayout = shadow_2d_layout_;
    // Adding: one silhouette per sample across the source, each carrying its share, so
    // what a fragment collects is how much of the source is hidden from it. Two walls
    // over one pixel add past a whole shadow, and the read clamps.
    desc.blend = BlendMode::PmaAdditive;
    desc.blendEnabled = true;
    desc.depthTest = false;
    desc.depthWrite = false;
    device_.setPipeline(device_.createPipeline(desc));
    // The camera's own rect, as the scene pass will use it: the mask and the frame it
    // shadows have to land on the same pixels, and opening a pass resets the viewport.
    device_.setViewport(std::max(scene_viewport_.x, 0), std::max(scene_viewport_.y, 0),
                        static_cast<i32>(scene_viewport_.w), static_cast<i32>(scene_viewport_.h));
    context_.updateCameraConstants(view_projection_);
    device_.setVertexBuffer(0, mask.vbo, 0);
    device_.setIndexBuffer(BufferHandle::Invalid);
    device_.drawArrays(0, static_cast<u32>(mask.vertices.size() / kShadow2DFloats));
}

bool RenderFrame::hasShape2DLight(ecs::Registry& registry) {
    auto view = registry.activeView<ecs::Transform, ecs::Light>();
    for (auto entity : view) {
        const auto& light = view.get<ecs::Light>(entity);
        if (!light.enabled || !light.cookie.isValid()) continue;
        Texture* tex = resource_manager_.getTexture(light.cookie);
        if (tex && tex->getId() != 0) return true;
    }
    return false;
}


// The shape mask — the same target as the shadow mask above, carrying the other half
// of "how much of this light is here": what its own cookie covers.

void RenderFrame::collectShape2D(ecs::Registry& registry) {
    shape_2d_lights_.clear();
    shape_2d_resource_ = rg::kNoResource;
    shape_2d_texture_id_ = 0;
    shape_2d_wanted_ = false;

    const LightConstants& lights = context_.lights().data();
    auto view = registry.activeView<ecs::Transform, ecs::Light>();
    for (auto entity : view) {
        if (shape_2d_lights_.size() >= MAX_SHAPE_2D_LIGHTS) break;
        const auto& light = view.get<ecs::Light>(entity);
        if (!light.enabled || !light.cookie.isValid()) continue;
        Texture* tex = resource_manager_.getTexture(light.cookie);
        if (!tex || tex->getId() == 0) continue;

        // The light's own slot, found by where it stands: the collect wrote the array,
        // and a light the cap dropped has no slot to give a channel to.
        const glm::vec3 p = [&] {
            auto& transform = view.get<ecs::Transform>(entity);
            transform.ensureDecomposed();
            return rebased(transform.worldPosition);
        }();
        u32 slot = MAX_LIGHTS;
        for (u32 i = 0; i < context_.lights().count(); ++i) {
            const GpuLight& gpu = lights.lights[i];
            if (gpu.posDir.z > 1.5f || gpu.posDir.z < 0.5f) {
                if (std::abs(gpu.posDir.x - p.x) < 1e-3f && std::abs(gpu.posDir.y - p.y) < 1e-3f) {
                    slot = i;
                    break;
                }
            }
        }
        if (slot >= MAX_LIGHTS) continue;

        // The light's own reach where the author named no size: a shape smaller than the
        // reach cuts the light off, and one larger is trimmed by the falloff anyway.
        const f32 reach = std::max(light.radius, 0.0f) * 2.0f;
        const f32 w = light.cookieSize.x > 0.0f ? light.cookieSize.x : reach;
        const f32 h = light.cookieSize.y > 0.0f ? light.cookieSize.y : reach;
        if (w <= 0.0f || h <= 0.0f) continue;

        auto& transform = view.get<ecs::Transform>(entity);
        const glm::vec2 turn = flatTurnZ(transform.worldRotation);
        const auto corner = [&](f32 sx, f32 sy) {
            const f32 lx = sx * w * 0.5f;
            const f32 ly = sy * h * 0.5f;
            return glm::vec2{p.x + lx * turn.x - ly * turn.y, p.y + lx * turn.y + ly * turn.x};
        };
        Shape2DLight entry;
        entry.corners[0] = corner(-1.0f, -1.0f);
        entry.corners[1] = corner(1.0f, -1.0f);
        entry.corners[2] = corner(1.0f, 1.0f);
        entry.corners[3] = corner(-1.0f, 1.0f);
        entry.texture = tex->getId();
        entry.slot = slot;
        shape_2d_lights_.push_back(entry);
    }
    if (shape_2d_lights_.empty()) return;

    for (u32 i = 0; i < shape_2d_lights_.size(); ++i) {
        context_.lights().setLightShape2DChannel(shape_2d_lights_[i].slot, i);
    }

    // Layer 1 of the frame's screen array, made in prepareFrameScreen. Drawn at the target's own size, so a fragment reads the
    // texel under it: the cookie's soft edge is in the texels, not in a filter between them.
    shape_2d_wanted_ = true;
}

void RenderFrame::releaseShape2DResources() {
    if (shape_2d_vbo_ != BufferHandle::Invalid) device_.deleteBuffer(shape_2d_vbo_);
    if (shape_2d_layout_ != VertexLayoutHandle::Invalid) device_.deleteVertexLayout(shape_2d_layout_);
    shape_2d_vbo_ = BufferHandle::Invalid;
    shape_2d_vbo_bytes_ = 0;
    shape_2d_layout_ = VertexLayoutHandle::Invalid;
}

bool RenderFrame::ensureShape2DShader() {
    if (shape_2d_shader_.isValid()) return true;
    if (shape_2d_shader_tried_) return false;
    shape_2d_shader_tried_ = true;

    auto& resources = resource_manager_;
    const auto target = resources.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::LIGHTSHAPE2D);
    shape_2d_shader_ = resources.createShader(
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", {}, target),
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", {}, target),
        /*rewriteLoose=*/false, resources.preferredShaderLanguage());
    if (!shape_2d_shader_.isValid()) {
        ES_LOG_ERROR("RenderFrame: no 2D light-shape shader; shaped lights are off this run");
        return false;
    }

    VertexLayoutDesc layout;
    layout.attributeCount = 3;
    layout.strides[0] = kShape2DFloats * sizeof(f32);
    layout.attributes[0] = {0, 2, GfxDataType::Float, false, 0, 0};
    layout.attributes[1] = {1, 2, GfxDataType::Float, false, 2 * sizeof(f32), 0};
    layout.attributes[2] = {2, 4, GfxDataType::Float, false, 4 * sizeof(f32), 0};
    shape_2d_layout_ = device_.createVertexLayout(layout);
    return shape_2d_layout_ != VertexLayoutHandle::Invalid;
}

void RenderFrame::declareShape2DPass() {
    if (shape_2d_resource_ == rg::kNoResource) return;

    rg::PassDesc mask;
    mask.name = "light-shape-2d";
    mask.write = shape_2d_resource_;
    mask.clear = true;
    // Zero is "this light's shape does not reach here", which is what a frame whose
    // quads come back empty has to read as.
    mask.clearColor[0] = mask.clearColor[1] = mask.clearColor[2] = 0.0f;
    mask.clearColor[3] = 0.0f;
    mask.execute = [this](const rg::PassContext&) { executeShape2DPass(); };
    graph_.addPass(std::move(mask));
}

void RenderFrame::executeShape2DPass() {
    if (shape_2d_resource_ == rg::kNoResource) return;
    if (!ensureShape2DShader()) return;

    ES_PROFILE_SCOPE("render.lightshape2d");
    ES_PROFILE_COUNTER("render.lightshape2d.lights", static_cast<u32>(shape_2d_lights_.size()));

    shape_2d_vertices_.clear();
    for (u32 i = 0; i < shape_2d_lights_.size(); ++i) {
        const Shape2DLight& light = shape_2d_lights_[i];
        const glm::vec2 uv[4] = {{0.0f, 0.0f}, {1.0f, 0.0f}, {1.0f, 1.0f}, {0.0f, 1.0f}};
        const u32 order[6] = {0, 1, 2, 0, 2, 3};
        for (u32 k = 0; k < 6; ++k) {
            const u32 c = order[k];
            shape_2d_vertices_.push_back(light.corners[c].x);
            shape_2d_vertices_.push_back(light.corners[c].y);
            shape_2d_vertices_.push_back(uv[c].x);
            shape_2d_vertices_.push_back(uv[c].y);
            for (u32 ch = 0; ch < 4; ++ch) {
                shape_2d_vertices_.push_back(ch == i ? 1.0f : 0.0f);
            }
        }
    }
    if (shape_2d_vertices_.empty()) return;

    const u32 bytes = static_cast<u32>(shape_2d_vertices_.size() * sizeof(f32));
    if (shape_2d_vbo_ == BufferHandle::Invalid || bytes > shape_2d_vbo_bytes_) {
        if (shape_2d_vbo_ != BufferHandle::Invalid) device_.deleteBuffer(shape_2d_vbo_);
        shape_2d_vbo_bytes_ = std::max(bytes * 2u, 1024u);
        shape_2d_vbo_ = device_.createBuffer(
            {GfxBufferUsage::Vertex, shape_2d_vbo_bytes_, /*dynamic=*/true}, GfxContent::transient(), nullptr);
        if (shape_2d_vbo_ == BufferHandle::Invalid) return;
    }
    device_.updateBuffer(shape_2d_vbo_, 0, shape_2d_vertices_.data(), bytes);

    Shader* shader = resource_manager_.getShader(shape_2d_shader_);
    if (!shader) return;

    PipelineDesc desc{};
    desc.program = shader->handle();
    desc.vertexLayout = shape_2d_layout_;
    // Adding: the channels are independent, so what a quad writes lands only in its
    // own — and two quads of one light are not a thing this pass builds.
    desc.blend = BlendMode::PmaAdditive;
    desc.blendEnabled = true;
    desc.depthTest = false;
    desc.depthWrite = false;
    device_.setPipeline(device_.createPipeline(desc));
    device_.setViewport(std::max(scene_viewport_.x, 0), std::max(scene_viewport_.y, 0),
                        static_cast<i32>(scene_viewport_.w), static_cast<i32>(scene_viewport_.h));
    context_.updateCameraConstants(view_projection_);
    device_.setVertexBuffer(0, shape_2d_vbo_, 0);
    device_.setIndexBuffer(BufferHandle::Invalid);
    // One draw per light: the cookie is the draw's own texture, which is what an atlas
    // would exist to avoid — and four quads do not need one.
    for (u32 i = 0; i < shape_2d_lights_.size(); ++i) {
        device_.bindTexture(0, TextureHandle{shape_2d_lights_[i].texture});
        device_.drawArrays(i * 6, 6);
    }

    shape_2d_texture_id_ = static_cast<u32>(graph_.textureOf(shape_2d_resource_));
}

}  // namespace esengine
