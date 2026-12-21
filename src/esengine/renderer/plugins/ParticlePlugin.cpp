// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "ParticlePlugin.hpp"
#include "../draw/BatchBuilder.hpp"
#include "../frame/RenderContext.hpp"
#include "../frame/RenderFrame.hpp"
#ifdef ES_ENABLE_PARTICLES
#include "../frame/GpuParticles.hpp"
#endif
#include "../rhi/Shader.hpp"
#include "../rhi/ParticleInstanceData.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"
#include "../rhi/Texture.hpp"
#include "../draw/BatchVertex.hpp"   // packColor
#include "../../resource/ShaderParser.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/ParticleEmitter.hpp"
#include "../../particle/ParticleWorlds.hpp"
#include "../../particle/Particle.hpp"

#include "../../particle/ParticleStretch.hpp"
#include <algorithm>
#include <string>
#include <cmath>

namespace esengine {

void ParticlePlugin::init(RenderFrameContext& ctx) {
    // Whether emitters that ask to simulate on the GPU can: the device says, and the CPU sim falls back where it cannot.
#ifdef ES_ENABLE_PARTICLES
    if (worlds_) {
        const bool available = ctx.frame && ctx.frame->gpuParticleWorlds() && ctx.frame->gpuParticleWorlds()->available();
        worlds_->setGpuAvailable(available, available && ctx.frame->gpuParticleWorlds()->vertexOnly());
    }
#endif
    // Particle instancing shader, authored as particle.esshader (single source,
    // WGSL twin included) and embedded for the web build. Attribute locations
    // are explicit, so no name bindings.
    if (particle_shader_handle_.isValid()) ctx.resources.releaseShader(particle_shader_handle_);
    if (particle_premultiplied_handle_.isValid()) ctx.resources.releaseShader(particle_premultiplied_handle_);
    for (const auto& entry : fogged_shaders_) {
        if (entry.second.isValid()) ctx.resources.releaseShader(entry.second);
    }
    fogged_shaders_.clear();
    particle_shader_id_ = compileProgram(ctx, { "PARTICLE" }, particle_shader_handle_);
    particle_premultiplied_id_ = compileProgram(ctx, { "PARTICLE", "PREMULTIPLY_OUTPUT" }, particle_premultiplied_handle_);
}

u32 ParticlePlugin::compileProgram(RenderFrameContext& ctx, const std::vector<std::string>& features, resource::ShaderHandle& handle) {
    // The same feature a material's particle variant is compiled with, so the built-in fragment and an authored one sit on one vertex stage.
    const auto target = ctx.resources.preferredShaderTarget();
    const auto parsed = resource::ShaderParser::parse(ShaderEmbeds::PARTICLE);
    handle = ctx.resources.createShaderWithBindings(
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", features, target),
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", features, target),
        {}, ctx.resources.preferredShaderLanguage(), ctx.resources.deferLinks());
    Shader* shader = ctx.resources.getShader(handle);
    if (!shader || !shader->isValid()) return 0;
    if (shader->language() == GfxShaderLanguage::GLSL_ES300) {
        // Sampler seeding is a GLSL concept; on WGSL the texture rides the
        // bind group. After it links: at once, or when a draw first needs it.
        shader->whenLinked([](Shader& s) {
            s.bind();
            for (i32 unit = 0; unit < 8; ++unit) {
                s.setUniform("u_textures[" + std::to_string(unit) + "]", unit);
            }
            s.unbind();
        });
    }
    return shader->getProgramId();
}

u32 ParticlePlugin::foggedProgram(RenderFrameContext& ctx, FogCovers covers, bool premultiplied) {
    const auto [entry, added] = fogged_shaders_.try_emplace(static_cast<u32>(covers) * 2u + u32{premultiplied});
    if (added) {
        std::vector<std::string> features{ "PARTICLE" };
        if (premultiplied) features.emplace_back("PREMULTIPLY_OUTPUT");
        pushHeightFogFeatures(features, SceneFogDraw::HeightVertex, covers, GfxShaderLanguage::WGSL);
        const u32 program = compileProgram(ctx, features, entry->second);
        if (program != 0 && ctx.materials) ctx.materials->markHeightFogProgram(program);
        return program;
    }
    const Shader* shader = ctx.resources.getShader(entry->second);
    return shader && shader->isValid() ? shader->getProgramId() : 0;
}

void ParticlePlugin::collect(RenderCollectContext& collect_ctx) {
    auto& registry = collect_ctx.registry;
    auto& clips = collect_ctx.clip_state;
    auto& buffers = collect_ctx.buffer_pool;
    auto& draw_list = collect_ctx.draw_list;
    auto& ctx = collect_ctx.frame_context;
    if (!worlds_ || particle_shader_id_ == 0 || registry.countOf<ecs::ParticleEmitter>() == 0) return;
#ifdef ES_ENABLE_PARTICLES
    // Asked again each frame: a driver that refuses the kernel is only found out once an emitter first asks for it.
    if (ctx.frame && ctx.frame->gpuParticleWorlds()) {
        const auto* gpuWorlds = ctx.frame->gpuParticleWorlds();
        const bool available = gpuWorlds->available();
        worlds_->setGpuAvailable(available, available && gpuWorlds->vertexOnly());
    }
#endif
    const auto system = worlds_->forRegistry(registry);

    auto emitterView = registry.activeView<ecs::Transform, ecs::ParticleEmitter>();

    for (auto entity : emitterView) {
        if (!collect_ctx.accepts(entity)) continue;
        const auto& emitter = emitterView.get<ecs::ParticleEmitter>(entity);
        if (!emitter.enabled) continue;

        auto& transform = emitterView.get<ecs::Transform>(entity);
        transform.ensureDecomposed();

        const auto* state = system->getState(entity);
        if (!state) continue;

        // A GPU emitter's particles are in a buffer a kernel writes: this frame's step is queued, and the draw is told
        // where to read them. The CPU has nothing per particle to do.
        BufferHandle gpuInstances = BufferHandle::Invalid;
        BufferHandle gpuSegments = BufferHandle::Invalid;
        u32 gpuSegmentCount = 0;
        u32 particleCount = 0;
        if (state->gpu) {
#ifdef ES_ENABLE_PARTICLES
            // The screen's overlay is not drawn through the graph the kernel runs in.
            if (!ctx.frame || !ctx.frame->gpuParticleWorlds() || collect_ctx.isOverlay()) continue;
            auto& gpu = ctx.frame->gpuParticleWorlds()->forWorld(system);
            buffers.reserveStream(LayoutId::ParticleInstance);
            particle::GpuStep step;
            if (!system->peekGpuStep(entity, step)) continue;
            if (!gpu.submit(entity, emitter, transform, step, collect_ctx.camera.eye, gpuInstances, gpuSegments, gpuSegmentCount)) continue;
            particleCount = step.drawCount;
#else
            continue;  // no compute in this build: ParticleSystem never marks an emitter GPU-simulated
#endif
        } else {
            particleCount = state->pool.aliveCount();
        }
        if (particleCount == 0) continue;

        u32 textureId = ctx.white_texture_id;
        if (emitter.texture.isValid()) {
            Texture* tex = ctx.resources.getTexture(emitter.texture);
            if (tex) textureId = tex->getId();
        }

        i32 cols = std::max(emitter.spriteColumns, 1);
        i32 rows = std::max(emitter.spriteRows, 1);
        f32 uvScaleX = 1.0f / static_cast<f32>(cols);
        f32 uvScaleY = 1.0f / static_cast<f32>(rows);
        bool sheet = (cols > 1 || rows > 1);

        bool isLocalSpace = emitter.simulationSpace ==
                            static_cast<i32>(ecs::SimulationSpace::Local);
        const glm::vec3 emitterWorldPos = rebased(transform);
        const glm::vec2 emitterScale(transform.worldScale);
        const auto& rot = transform.worldRotation;
        const f32 emitterAngle = isLocalSpace ? 2.0f * std::atan2(rot.z, rot.w) : 0.0f;
        const bool rotateEmitter = std::abs(emitterAngle) > 0.001f;
        const f32 cosA = rotateEmitter ? std::cos(emitterAngle) : 1.0f;
        const f32 sinA = rotateEmitter ? std::sin(emitterAngle) : 0.0f;
        const auto toRenderPosition = [&](glm::vec3 position) {
            if (!isLocalSpace) return rebased(position);
            // Scale and turn in the emitter's plane. Depth rides through it.
            const glm::vec3 relative = position * glm::vec3(emitterScale, 1.0f);
            if (rotateEmitter) {
                return emitterWorldPos + glm::vec3(relative.x * cosA - relative.y * sinA,
                    relative.x * sinA + relative.y * cosA, relative.z);
            }
            return emitterWorldPos + relative;
        };

        BlendMode blendMode = static_cast<BlendMode>(emitter.blendMode);

        u32 instByteOffset = 0;
        ParticleInstanceData* inst = nullptr;
        if (!state->gpu) {
            instByteOffset = buffers.allocVertices(LayoutId::ParticleInstance,
                                                   particleCount * sizeof(ParticleInstanceData));
            inst = reinterpret_cast<ParticleInstanceData*>(
                buffers.vertexData(LayoutId::ParticleInstance) + instByteOffset);
        }

        const bool stretched = emitter.renderMode == static_cast<i32>(ecs::ParticleRenderMode::Stretched);
        const f32 lengthScale = emitter.lengthScale;
        const f32 velocityScale = emitter.velocityScale;
        const f32 intensity = std::max(emitter.intensity, 0.0f);
        const f32 align = static_cast<f32>(particle::renderAlignment(emitter));

        u32 i = 0;
        if (!state->gpu) state->pool.forEachAlive([&](const particle::Particle& p) {
            const glm::vec3 renderPos = toRenderPosition(p.position);
            glm::vec2 size = isLocalSpace ? glm::vec2(p.size) * emitterScale : glm::vec2(p.size);

            f32 u0 = 0.0f, v0 = 0.0f;
            if (sheet) {
                i32 col = p.sprite_frame % cols;
                i32 row = p.sprite_frame / cols;
                u0 = static_cast<f32>(col) * uvScaleX;
                v0 = static_cast<f32>(row) * uvScaleY;
            }

            f32 rotation = p.rotation;
            if (stretched) {
                glm::vec3 v = p.velocity + p.added_velocity;
                if (isLocalSpace) {
                    const glm::vec2 flat = glm::vec2(v) * emitterScale;
                    v = glm::vec3(flat.x * cosA - flat.y * sinA, flat.x * sinA + flat.y * cosA, v.z);
                }
                const glm::vec2 seen = particle::velocityOnScreen(v, towardViewer(renderPos, collect_ctx.camera));
                const particle::StretchedQuad quad = particle::stretchedQuad(seen, rotation, size.y, lengthScale, velocityScale);
                rotation = quad.rotation;
                size.y = quad.length;
            }

            ParticleInstanceData& d = inst[i++];
            d.px = renderPos.x;      d.py = renderPos.y;      d.pz = renderPos.z;
            d.sx = size.x;           d.sy = size.y;
            d.rotation = rotation;
            d.color = packColor(p.color);
            d.uvOffsetX = u0;        d.uvOffsetY = v0;
            d.uvScaleX = sheet ? uvScaleX : 1.0f;
            d.uvScaleY = sheet ? uvScaleY : 1.0f;
            d.age = p.lifetime > 0.0f ? std::min(p.age / p.lifetime, 1.0f) : 1.0f;
            d.random = particle::unitHash(p.generation);
            d.intensity = intensity;
            d.lifetime = p.lifetime;
            d.align = align;
        });

        // A material replaces the program with one for the particle vertex source; unknown handles draw plainly.
        const bool takesColourAsIs = blendMode == BlendMode::Multiply || blendMode == BlendMode::Screen;
        u32 shaderId = takesColourAsIs && particle_premultiplied_id_ != 0 ? particle_premultiplied_id_ : particle_shader_id_;
        const SceneFogDraw fog = ctx.frame && ctx.resources.preferredShaderLanguage() == GfxShaderLanguage::WGSL
            ? ctx.frame->sceneFogDraw() : SceneFogDraw::None;
        if (const auto covers = fogCoversOf(blendMode); fog == SceneFogDraw::HeightVertex && covers) {
            if (const u32 program = foggedProgram(ctx, *covers, takesColourAsIs); program != 0) shaderId = program;
        }
        u32 materialId = 0;
        BlendMode blend = blendMode;
        // A material says how its particles meet the depth of the scene, as it does for a sprite or a trail: without one they are the
        // flat quads a 2D scene draws, which test nothing.
        bool materialDepth = false, depthTest = false, depthWrite = false;
        if (emitter.material != 0 && ctx.materials) {
            if (const MaterialRecord* m = ctx.materials->find(emitter.material)) {
                const u32 program = ctx.materials->particleProgram(emitter.material, ctx.resources, fog,
                                                                       fogCoversOf(m->blend).value_or(FogCovers::Surface));
                if (program != 0) {
                    shaderId = program;
                    materialId = emitter.material;
                    blend = m->blend;
                    materialDepth = true;
                    depthTest = m->depthTest;
                    depthWrite = m->depthWrite;
                }
            }
        }

        const i32 layer = collect_ctx.treeLayer(entity, emitter.layer);
        BatchDrawKey key{
            .stage = ctx.current_stage,
            .layer = layer,
            .shaderId = shaderId,
            .blend = blend,
            .textureId = textureId,
            .depth = collect_ctx.sortDepth(emitterWorldPos),
            // Sorted by world Y like every other draw — a burst left at y = 0
            // loses to any sprite standing anywhere else, so an emitter placed on
            // a character disappears behind them.
            .y = emitterWorldPos.y,
            .entity = entity,
            .type = RenderType::Particle,
            .materialId = materialId,
            .layoutId = LayoutId::ParticleInstance,
            .instanceCount = particleCount,
            .instanceBuffer = gpuInstances,
        };
        if (materialDepth) {
            key.depthTest = depthTest;
            key.depthWrite = depthWrite;
        }
        // The stream's static unit-quad indices (offset 0) drawn once per particle,
        // with the instance slice based at instByteOffset.
        pushBatchDraw(draw_list, clips, instByteOffset, 0, 0, 6, key);

        // A kernel writes a GPU emitter's trails as quads the particle draw already knows how to draw.
        if (gpuSegments != BufferHandle::Invalid && gpuSegmentCount > 0) {
            BatchDrawKey segmentKey = key;
            segmentKey.textureId = ctx.white_texture_id;
            segmentKey.instanceCount = gpuSegmentCount;
            segmentKey.instanceBuffer = gpuSegments;
            pushBatchDraw(draw_list, clips, 0, 0, 0, 6, segmentKey);
        }

        // --- Per-particle trails ---
        // A CPU ribbon per particle through the Batch face, as TrailRenderer; opt-in.
        if (!state->gpu && emitter.trailEnabled && emitter.trailWidth > 0.0f &&
            state->trail_count.size() == state->pool.particles().size()) {
            BatchDrawKey trailKey{
                .stage = ctx.current_stage,
                .layer = layer,
                .shaderId = ctx.batch_shader_id,
                .blend = blendMode,
                .textureId = ctx.white_texture_id,
                .depth = collect_ctx.sortDepth(emitterWorldPos),
                .y = emitterWorldPos.y,
                .entity = entity,
                .type = RenderType::Trail,
            };
            const int keep = std::min(std::max(emitter.trailPoints, 2), particle::kMaxTrailPoints);
            const auto& particles = state->pool.particles();

            for (std::size_t idx = 0; idx < particles.size(); ++idx) {
                const particle::Particle& p = particles[idx];
                if (!p.alive || state->trail_count[idx] == 0) continue;
                const glm::vec3* ring = &state->trail_pos[idx * particle::kMaxTrailPoints];

                // Centerline: recorded points (oldest→newest) then the live head.
                trail_center_.clear();
                int m = std::min<int>(state->trail_count[idx], keep);
                for (int k = 0; k < m; ++k) trail_center_.push_back(toRenderPosition(ring[k]));
                const glm::vec3 head = toRenderPosition(p.position);
                glm::vec3 dHead = head - trail_center_.back();
                if (glm::dot(dHead, dHead) > 1e-4f) trail_center_.push_back(head);
                const int n = static_cast<int>(trail_center_.size());
                if (n < 2) continue;

                // Two verts per point, t 0 at the faded tail to 1 at the head, widened along ribbonSide.
                trail_verts_.clear();
                glm::vec3 lastTangent(1.0f, 0.0f, 0.0f);
                glm::vec3 lastSide(0.0f, 1.0f, 0.0f);
                for (int j = 0; j < n; ++j) {
                    const glm::vec3& a = trail_center_[j == 0 ? 0 : j - 1];
                    const glm::vec3& b = trail_center_[j + 1 == n ? j : j + 1];
                    glm::vec3 seg = b - a;
                    f32 len = glm::length(seg);
                    glm::vec3 tangent = len > 1e-6f ? seg / len : lastTangent;
                    lastTangent = tangent;

                    f32 t = static_cast<f32>(j) / static_cast<f32>(n - 1);
                    f32 halfW = 0.5f * emitter.trailWidth * t;
                    glm::vec4 col = p.color;
                    col.a *= t;
                    u32 packed = packColor(col);

                    const glm::vec3& c = trail_center_[j];
                    const glm::vec3 side = ribbonSide(tangent, c, collect_ctx.camera, lastSide);
                    lastSide = side;
                    trail_verts_.push_back({c + side * halfW, packed, glm::vec2(1.0f - t, 0.0f)});
                    trail_verts_.push_back({c - side * halfW, packed, glm::vec2(1.0f - t, 1.0f)});
                }

                trail_indices_.clear();
                for (int j = 0; j + 1 < n; ++j) {
                    u32 l0 = static_cast<u32>(j) * 2, r0 = l0 + 1, l1 = l0 + 2, r1 = l0 + 3;
                    trail_indices_.push_back(l0); trail_indices_.push_back(r0); trail_indices_.push_back(r1);
                    trail_indices_.push_back(l0); trail_indices_.push_back(r1); trail_indices_.push_back(l1);
                }

                appendIndexedBatch(buffers, draw_list, clips,
                                   trail_verts_.data(), static_cast<u32>(trail_verts_.size()),
                                   trail_indices_.data(), static_cast<u32>(trail_indices_.size()),
                                   trailKey);
            }
        }
    }
}

}  // namespace esengine
