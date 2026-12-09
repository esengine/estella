// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The 2D scene's global illumination, by radiance cascades.
 *
 *        What gives light (Emitter2D) and what stops it (ShadowCaster2D) is drawn for this camera into a small target. Jump
 *        flooding then finds, for every texel, the nearest texel that holds anything, which is how far a ray may skip. The
 *        light is gathered by cascades of probes: the lowest has a probe every two texels and four directions marching a
 *        short way; each one up has probes half as dense, four times the directions and a stretch four times as long, so
 *        every cascade costs the same and together they reach across the view. Merged from the top down, each ray that
 *        reaches the end of its stretch open takes what the cascade above found beyond it; the lowest cascade's directions,
 *        averaged, are the light at each of its probes, which a Lit 2D surface adds to its ambient light.
 */
#include "./RenderFrame.hpp"
#include "../../core/Log.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/ShadowCaster2D.hpp"
#include "../../ecs/components/Emitter2D.hpp"
#include "../../ecs/components/GlobalIllumination2D.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"
#include "../../core/FrameProfiler.hpp"

#include <algorithm>
#include <cmath>

namespace esengine {

namespace {

/// Floats one vertex carries: position, then the step's four numbers (an emitter's colour in the scene step).
constexpr u32 kRadiance2DFloats = 6;

enum Radiance2DVariant : u32 { kRcScene = 0, kRcSeed, kRcJump, kRcCascade, kRcFluence, kRcVariants };

const char* const kRadiance2DFeatures[kRcVariants] = {"ES_RC_SCENE", "ES_RC_SEED", "ES_RC_JUMP", "ES_RC_CASCADE", "ES_RC_FLUENCE"};

/// The lowest cascade's stretch, in texels of the gather: as far as from one of its probes to the next.
constexpr f32 kRadiance2DReach = 2.0f;
/// The most cascades: the top one's stretch already crosses a target thousands of texels wide.
constexpr u32 kRadiance2DMaxCascades = 7;

inline f32 cross2(const glm::vec2& a, const glm::vec2& b) { return a.x * b.y - a.y * b.x; }

/// Cuts a simple polygon (either winding, concave or not) into triangles, written back over @p points three at a time. Ears
/// clipped one by one: a traced outline has tens of points, where this is cheap and a convex fan would cover what is not
/// inside.
void triangulate(std::vector<glm::vec2>& points) {
    const usize n = points.size();
    if (n < 3) { points.clear(); return; }
    f32 area = 0.0f;
    for (usize i = 0; i < n; ++i) area += cross2(points[i], points[(i + 1) % n]);
    const f32 turn = area >= 0.0f ? 1.0f : -1.0f;
    std::vector<u32> left(n);
    for (u32 i = 0; i < n; ++i) left[i] = i;
    std::vector<glm::vec2> out;
    out.reserve((n - 2) * 3);
    usize guard = 0;
    while (left.size() > 3 && guard++ < n * n) {
        bool cut = false;
        for (usize i = 0; i < left.size(); ++i) {
            const glm::vec2 a = points[left[(i + left.size() - 1) % left.size()]];
            const glm::vec2 b = points[left[i]];
            const glm::vec2 c = points[left[(i + 1) % left.size()]];
            if (cross2(b - a, c - b) * turn <= 0.0f) continue;
            bool empty = true;
            for (u32 k : left) {
                const glm::vec2 p = points[k];
                if (p == a || p == b || p == c) continue;
                if (cross2(b - a, p - a) * turn >= 0.0f && cross2(c - b, p - b) * turn >= 0.0f && cross2(a - c, p - c) * turn >= 0.0f) {
                    empty = false;
                    break;
                }
            }
            if (!empty) continue;
            out.push_back(a);
            out.push_back(b);
            out.push_back(c);
            left.erase(left.begin() + static_cast<std::ptrdiff_t>(i));
            cut = true;
            break;
        }
        if (!cut) break;  // not simple: what is left is drawn as a fan below
    }
    for (usize i = 1; i + 1 < left.size(); ++i) {
        out.push_back(points[left[0]]);
        out.push_back(points[left[i]]);
        out.push_back(points[left[i + 1]]);
    }
    points.swap(out);
}

}  // namespace

void RenderFrame::collectRadiance2D(ecs::Registry& registry) {
    radiance_2d_passes_.clear();
    radiance_2d_vertices_.clear();
    radiance_2d_light_ = rg::kNoResource;
    radiance_2d_light_texture_ = 0;
    radiance_2d_intensity_ = 0.0f;
    radiance_2d_uploaded_ = false;

    const ecs::GlobalIllumination2D* settings = nullptr;
    {
        auto view = registry.activeView<ecs::GlobalIllumination2D>();
        for (auto entity : view) {
            const auto& gi = view.get(entity);
            if (gi.enabled) { settings = &gi; break; }
        }
    }
    if (!settings || settings->intensity <= 0.0f) return;
    if (!device_.supportsFloatTargets() || scene_viewport_.w <= 0 || scene_viewport_.h <= 0) return;

    // The size: the view's, scaled, then rounded up so the top cascade's probes divide it, which is what lets every cascade
    // be the same texture. Enough cascades that the top one's stretch ends past the far corner.
    // The gather covers the view and a margin round it, drawn through the camera with clip space shrunk to fit: an emitter or a
    // wall just off screen lights and shades what is on it.
    const f32 share = std::clamp(settings->resolution, 0.125f, 1.0f);
    const f32 margin = std::clamp(settings->margin, 0.0f, 1.0f);
    const f32 grow = 1.0f + 2.0f * margin;
    radiance_2d_margin_ = margin;
    radiance_2d_view_projection_ = glm::scale(glm::mat4(1.0f), glm::vec3(1.0f / grow, 1.0f / grow, 1.0f)) * view_projection_;
    const f32 w = std::max(8.0f, static_cast<f32>(scene_viewport_.w) * share * grow);
    const f32 h = std::max(8.0f, static_cast<f32>(scene_viewport_.h) * share * grow);
    const f32 corner = std::sqrt(w * w + h * h);
    u32 cascades = 1;
    while (cascades < kRadiance2DMaxCascades
           && kRadiance2DReach * (std::pow(4.0f, static_cast<f32>(cascades)) - 1.0f) / 3.0f < corner) {
        ++cascades;
    }
    const u32 step = 1u << cascades;
    const u32 width = ((static_cast<u32>(std::ceil(w)) + step - 1) / step) * step;
    const u32 height = ((static_cast<u32>(std::ceil(h)) + step - 1) / step) * step;

    // The light this view gathered last frame, which the walls give back, and the target this frame's goes into.
    Radiance2DHistory& history = radiance_2d_history_[view_id_];
    // Two halves side by side: the light each probe gathered on the left, and the way it leans on the right (the luminance-weighted
    // mean of its directions over the mean), which a surface with a normal map reads to turn toward or away from the light.
    const u32 lightWidth = width;
    const u32 lightHeight = height / 2;
    if (!history.light[0] || history.light[0]->getSpecification().width != lightWidth || history.light[0]->getSpecification().height != lightHeight) {
        for (auto& light : history.light) {
            FramebufferSpec spec;
            spec.width = lightWidth;
            spec.height = lightHeight;
            spec.depthStencil = false;
            spec.linearFilter = true;
            spec.colorFormat = GfxPixelFormat::RGBA16F;
            light = Framebuffer::create(device_, spec);
            if (!light) return;
        }
        history.valid = false;
    }
    const f32 bounce = std::clamp(settings->bounce, 0.0f, 1.0f);
    const bool bounces = history.valid && bounce > 0.0f;
    const glm::mat4 lastViewProjection = history.viewProjection;

    // What emits and what stops, as triangles in world space: the walls first, then the emitters over them in their colour,
    // alpha 1. A wall is alpha 0.5, and carries where it stood in last frame's light (its uv there, worked out here through
    // that frame's view, so a camera that moved finds the same wall) and how much of that light it gives back.
    const auto wallVertex = [&](const glm::vec2& v) {
        const glm::vec4 clip = lastViewProjection * glm::vec4(v, 0.0f, 1.0f);
        const glm::vec2 uv = clip.w > 1e-6f ? glm::vec2(clip) / clip.w * 0.5f + 0.5f : glm::vec2(-1.0f);
        radiance_2d_vertices_.insert(radiance_2d_vertices_.end(), {v.x, v.y, uv.x, uv.y, bounces ? bounce : 0.0f, -0.5f});
    };
    const auto addShape = [&](const ecs::Transform& transform, const glm::vec2& size, const std::vector<glm::vec2>& path,
                              const glm::vec4& colour, bool wall) {
        const glm::vec3 p = rebased(transform.worldPosition);
        const glm::vec2 turn = flatTurnZ(transform.worldRotation);
        const auto place = [&](f32 lx, f32 ly) {
            return glm::vec2{p.x + lx * turn.x - ly * turn.y, p.y + lx * turn.y + ly * turn.x};
        };
        radiance_2d_points_.clear();
        if (path.size() >= 3) {
            for (const glm::vec2& local : path) radiance_2d_points_.push_back(place(local.x, local.y));
        } else {
            const f32 hx = size.x * 0.5f;
            const f32 hy = size.y * 0.5f;
            if (hx <= 0.0f || hy <= 0.0f) return;
            radiance_2d_points_ = {place(-hx, -hy), place(hx, -hy), place(hx, hy), place(-hx, hy)};
        }
        triangulate(radiance_2d_points_);
        for (const glm::vec2& v : radiance_2d_points_) {
            if (wall) {
                wallVertex(v);
            } else {
                radiance_2d_vertices_.insert(radiance_2d_vertices_.end(), {v.x, v.y, colour.r, colour.g, colour.b, colour.a});
            }
        }
    };
    u32 shapes = 0;
    {
        auto casters = registry.activeView<ecs::Transform, ecs::ShadowCaster2D>();
        for (auto entity : casters) {
            const auto& caster = casters.get<ecs::ShadowCaster2D>(entity);
            if (!caster.enabled) continue;
            auto& transform = casters.get<ecs::Transform>(entity);
            transform.ensureDecomposed();
            addShape(transform, caster.size, caster.path, glm::vec4(0.0f), true);
            ++shapes;
        }
        // A tilemap layer that casts 2D shadows is walls too: its painted cells, as the shadow pass placed them this frame.
        const u64 world = static_cast<u64>(registry.instanceId()) << 32;
        for (const auto& [key, edges] : tile_shadow_edges_2d_) {
            if ((key & ~0xFFFFFFFFull) != world || !edges.seen || !edges.placed) continue;
            const auto place = [&](f32 lx, f32 ly) {
                const glm::vec2 local = glm::vec2(lx, ly) + edges.offset;
                return glm::vec2{edges.origin.x + local.x * edges.turn.x - local.y * edges.turn.y,
                                 edges.origin.y + local.x * edges.turn.y + local.y * edges.turn.x};
            };
            for (const glm::vec4& r : edges.cells) {
                const glm::vec2 c[4] = {place(r.x, r.y), place(r.z, r.y), place(r.z, r.w), place(r.x, r.w)};
                for (const u32 i : {0u, 1u, 2u, 0u, 2u, 3u}) wallVertex(c[i]);
                ++shapes;
            }
        }
        auto emitters = registry.activeView<ecs::Transform, ecs::Emitter2D>();
        for (auto entity : emitters) {
            const auto& emitter = emitters.get<ecs::Emitter2D>(entity);
            if (!emitter.enabled || emitter.intensity <= 0.0f) continue;
            auto& transform = emitters.get<ecs::Transform>(entity);
            transform.ensureDecomposed();
            const glm::vec3 c = glm::vec3(emitter.color) * (emitter.color.a * emitter.intensity);
            addShape(transform, emitter.size, emitter.path, glm::vec4(c, 1.0f), false);
            ++shapes;
        }
    }
    const u32 sceneVertices = static_cast<u32>(radiance_2d_vertices_.size() / kRadiance2DFloats);

    const auto target = [&](u32 tw, u32 th, bool linear) {
        rg::TargetDesc desc;
        desc.width = tw;
        desc.height = th;
        desc.format = GfxPixelFormat::RGBA16F;
        desc.linearFilter = linear;
        return graph_.createTarget(desc);
    };
    // A quad over the whole target carrying one step's numbers.
    const auto quad = [&](f32 a, f32 b, f32 c, f32 d) {
        const u32 first = static_cast<u32>(radiance_2d_vertices_.size() / kRadiance2DFloats);
        const f32 corners[6][2] = {{-1, -1}, {1, -1}, {1, 1}, {-1, -1}, {1, 1}, {-1, 1}};
        for (const auto& k : corners) radiance_2d_vertices_.insert(radiance_2d_vertices_.end(), {k[0], k[1], a, b, c, d});
        return first;
    };

    const rg::ResourceId scene = target(width, height, false);
    // The walls read last frame's light. Bound every frame, as the WGSL names its unit whether it reads it or not: a frame with
    // none to read (the first, or no bounce) hands its walls a bounce of 0 and they read nothing from it.
    std::vector<rg::ResourceId> sceneReads;
    {
        Framebuffer& last = *history.light[history.latest];
        const rg::ResourceId read = graph_.importTexture(last.getColorAttachment(), lightWidth, lightHeight);
        if (read != rg::kNoResource) sceneReads.push_back(read);
    }
    radiance_2d_passes_.push_back({kRcScene, sceneReads, scene, 0, sceneVertices, "radiance-2d-scene"});
    rg::ResourceId seeds = target(width, height, false);
    radiance_2d_passes_.push_back({kRcSeed, {scene}, seeds, quad(0, 0, 0, 0), 6, "radiance-2d-seed"});
    u32 jump = 1;
    while (jump * 2 < std::max(width, height)) jump *= 2;
    for (; jump >= 1; jump /= 2) {
        const rg::ResourceId next = target(width, height, false);
        radiance_2d_passes_.push_back({kRcJump, {seeds}, next, quad(static_cast<f32>(jump), 0, 0, 0), 6, "radiance-2d-jump"});
        seeds = next;
    }
    // How a cascade takes the next one's light: one ray and a filter after it, or a ray to each of the four probes round it.
    const bool smooth = settings->smooth;
    rg::ResourceId above = rg::kNoResource;
    for (u32 level = cascades; level-- > 0;) {
        const rg::ResourceId here = target(width, height, false);
        const bool merges = above != rg::kNoResource;
        // The top cascade has nothing above to read; it is handed the seeds there so every unit it names is bound.
        radiance_2d_passes_.push_back({kRcCascade, {scene, seeds, merges ? above : seeds}, here,
                                       quad(static_cast<f32>(level), static_cast<f32>(cascades), kRadiance2DReach,
                                            merges ? (smooth ? 2.0f : 1.0f) : 0.0f),
                                       6, "radiance-2d-cascade"});
        above = here;
    }
    // Into the history target not last frame's, which the walls above read: next frame's walls read this one.
    const u32 next = history.valid ? 1u - history.latest : 0u;
    Framebuffer& out = *history.light[next];
    radiance_2d_light_ = graph_.importTarget(out.handle(), lightWidth, lightHeight, /*output=*/false, out.getColorAttachment());
    if (radiance_2d_light_ == rg::kNoResource) { radiance_2d_passes_.clear(); return; }
    radiance_2d_passes_.push_back({kRcFluence, {above}, radiance_2d_light_, quad(0, 0, 0, 0), 6, "radiance-2d-light"});
    radiance_2d_intensity_ = settings->intensity;
    history.latest = next;
    history.valid = true;
    history.viewProjection = radiance_2d_view_projection_;

    ES_PROFILE_COUNTER("render.radiance2d.shapes", shapes);
    ES_PROFILE_COUNTER("render.radiance2d.cascades", cascades);
    ES_PROFILE_COUNTER("render.radiance2d.width", width);
}

void RenderFrame::releaseRadiance2DResources() {
    radiance_2d_history_.clear();
    if (radiance_2d_vbo_ != BufferHandle::Invalid) device_.deleteBuffer(radiance_2d_vbo_);
    if (radiance_2d_layout_ != VertexLayoutHandle::Invalid) device_.deleteVertexLayout(radiance_2d_layout_);
    radiance_2d_vbo_ = BufferHandle::Invalid;
    radiance_2d_vbo_bytes_ = 0;
    radiance_2d_layout_ = VertexLayoutHandle::Invalid;
}

bool RenderFrame::ensureRadiance2DShaders() {
    if (radiance_2d_layout_ != VertexLayoutHandle::Invalid) return true;
    if (radiance_2d_shaders_tried_) return false;
    radiance_2d_shaders_tried_ = true;

    auto& resources = resource_manager_;
    const auto target = resources.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::RADIANCE2D);
    for (u32 v = 0; v < kRcVariants; ++v) {
        const std::vector<std::string> features{kRadiance2DFeatures[v]};
        radiance_2d_shaders_[v] = resources.createShader(
            resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", features, target),
            resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", features, target),
            /*rewriteLoose=*/false, resources.preferredShaderLanguage());
        Shader* shader = resources.getShader(radiance_2d_shaders_[v]);
        if (!shader) {
            ES_LOG_ERROR("RenderFrame: no 2D global illumination shader ({}); it is off this run", kRadiance2DFeatures[v]);
            return false;
        }
        // GLSL names its inputs; they are the graph's units 0..2, in the order a pass reads them.
        if (shader->language() == GfxShaderLanguage::GLSL_ES300) {
            shader->bind();
            const char* names[3] = {"u_rc0", "u_rc1", "u_rc2"};
            for (i32 unit = 0; unit < 3; ++unit) {
                if (shader->hasUniform(names[unit])) shader->setUniform(names[unit], unit);
            }
            shader->unbind();
        }
    }

    VertexLayoutDesc layout;
    layout.attributeCount = 2;
    layout.strides[0] = kRadiance2DFloats * sizeof(f32);
    layout.attributes[0] = {0, 2, GfxDataType::Float, false, 0, 0};
    layout.attributes[1] = {1, 4, GfxDataType::Float, false, 2 * sizeof(f32), 0};
    radiance_2d_layout_ = device_.createVertexLayout(layout);
    return radiance_2d_layout_ != VertexLayoutHandle::Invalid;
}

void RenderFrame::declareRadiance2DPasses() {
    for (u32 i = 0; i < radiance_2d_passes_.size(); ++i) {
        const Radiance2DPass& step = radiance_2d_passes_[i];
        rg::PassDesc pass;
        pass.name = step.name;
        pass.reads = step.reads;
        pass.write = step.write;
        // Only the scene is drawn over part of its target; every other step covers all of its own.
        pass.clear = step.variant == kRcScene;
        pass.clearColor[0] = pass.clearColor[1] = pass.clearColor[2] = pass.clearColor[3] = 0.0f;
        // The light goes into a target the graph does not own, which the scene reads through a pinned unit.
        pass.keep = step.variant == kRcFluence;
        pass.execute = [this, i](const rg::PassContext&) { executeRadiance2DPass(i); };
        graph_.addPass(std::move(pass));
    }
}

void RenderFrame::executeRadiance2DPass(u32 index) {
    if (index >= radiance_2d_passes_.size() || !ensureRadiance2DShaders()) return;
    const Radiance2DPass& step = radiance_2d_passes_[index];
    ES_PROFILE_SCOPE("render.radiance2d");
    if (step.variant == kRcFluence) {
        const auto& history = radiance_2d_history_[view_id_];
        if (history.light[history.latest]) radiance_2d_light_texture_ = static_cast<u32>(history.light[history.latest]->getColorAttachment());
    }
    if (step.vertexCount == 0) return;

    if (!radiance_2d_uploaded_) {
        const u32 bytes = static_cast<u32>(radiance_2d_vertices_.size() * sizeof(f32));
        if (radiance_2d_vbo_ == BufferHandle::Invalid || bytes > radiance_2d_vbo_bytes_) {
            if (radiance_2d_vbo_ != BufferHandle::Invalid) device_.deleteBuffer(radiance_2d_vbo_);
            radiance_2d_vbo_bytes_ = std::max(bytes * 2u, 4096u);
            radiance_2d_vbo_ = device_.createBuffer(
                {GfxBufferUsage::Vertex, radiance_2d_vbo_bytes_, /*dynamic=*/true}, GfxContent::transient(), nullptr);
            if (radiance_2d_vbo_ == BufferHandle::Invalid) return;
        }
        device_.updateBuffer(radiance_2d_vbo_, 0, radiance_2d_vertices_.data(), bytes);
        radiance_2d_uploaded_ = true;
    }

    Shader* shader = resource_manager_.getShader(radiance_2d_shaders_[step.variant]);
    if (!shader) return;
    PipelineDesc desc{};
    desc.program = shader->handle();
    desc.vertexLayout = radiance_2d_layout_;
    desc.blendEnabled = false;
    desc.depthTest = false;
    desc.depthWrite = false;
    device_.setPipeline(device_.createPipeline(desc));
    if (step.variant == kRcScene) context_.updateCameraConstants(radiance_2d_view_projection_);
    device_.setVertexBuffer(0, radiance_2d_vbo_, 0);
    device_.setIndexBuffer(BufferHandle::Invalid);
    device_.drawArrays(step.firstVertex, step.vertexCount);
}

}  // namespace esengine
