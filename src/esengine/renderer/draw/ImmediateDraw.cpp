// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ImmediateDraw.cpp
 * @brief   Immediate-mode 2D drawing through the frame's buffer and pipeline path.
 */

#include "./ImmediateDraw.hpp"
#include "../rhi/GfxDevice.hpp"
#include "../frame/RenderContext.hpp"
#include "../rhi/Shader.hpp"
#include "../rhi/ShaderEmbeds.generated.hpp"
#include "./BatchVertex.hpp"
#include "./BatchTint.hpp"
#include "../../resource/ShaderParser.hpp"
#include "../../resource/ResourceManager.hpp"
#include "../../core/Log.hpp"

#include <glm/gtc/constants.hpp>
#include <glm/gtc/type_ptr.hpp>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <string>

namespace esengine {

namespace {

constexpr glm::vec2 QUAD_LOCAL[4] = {
    {-0.5f, -0.5f}, {0.5f, -0.5f}, {0.5f, 0.5f}, {-0.5f, 0.5f}
};
constexpr glm::vec2 QUAD_UV[4] = {
    {0.0f, 0.0f}, {1.0f, 0.0f}, {1.0f, 1.0f}, {0.0f, 1.0f}
};

constexpr f32 NEAR_CLIP_NUDGE = 1e-4f;

/// Records the instance stream is first made for; it doubles from there.
constexpr u32 INITIAL_INSTANCE_RECORDS = 4096;

/** Cut a world segment against the canonical clip-space near plane (z >= -w). */
bool clipLineToNearPlane(glm::vec3& from, glm::vec3& to, const glm::mat4& viewProjection) {
    const auto side = [&viewProjection](const glm::vec3& point) {
        const glm::vec4 clip = viewProjection * glm::vec4(point, 1.0f);
        return clip.z + clip.w;
    };
    const f32 fromSide = side(from);
    const f32 toSide = side(to);
    if (!std::isfinite(fromSide) || !std::isfinite(toSide)) return false;
    if (fromSide >= 0.0f && toSide >= 0.0f) return true;
    if (fromSide < 0.0f && toSide < 0.0f) return false;

    const f32 crossing = fromSide / (fromSide - toSide);
    const f32 t = fromSide >= 0.0f
        ? crossing * (1.0f - NEAR_CLIP_NUDGE)
        : crossing + (1.0f - crossing) * NEAR_CLIP_NUDGE;
    const glm::vec3 cut = glm::mix(from, to, t);
    if (fromSide >= 0.0f) to = cut;
    else from = cut;
    return true;
}

/** Unproject one framebuffer-pixel offset at an anchor's clip depth. */
bool screenOffsetPoint(const glm::dmat4& inverseViewProjection,
                       const glm::vec3& anchor, f32 clipW,
                       const glm::vec2& ndcOffset,
                       glm::vec3& point) {
    // Keep the original point: projecting and unprojecting it can round its
    // depth away near a distant far plane. Only invert the screen-space delta.
    const glm::dvec4 delta = inverseViewProjection * glm::dvec4(glm::dvec2(ndcOffset) * static_cast<f64>(clipW), 0.0, 0.0);
    const f64 w = 1.0 + delta.w;
    if (!std::isfinite(w) || std::abs(w) < 1e-9) return false;
    point = glm::vec3((glm::dvec3(anchor) + glm::dvec3(delta)) / w);
    return std::isfinite(point.x) && std::isfinite(point.y) && std::isfinite(point.z);
}

}  // namespace

ImmediateDraw::ImmediateDraw(GfxDevice& device, RenderContext& context,
                             resource::ResourceManager& resource_manager)
    : device_(device)
    , context_(context)
    , resource_manager_(resource_manager)
    , pool_(device) {
}

ImmediateDraw::~ImmediateDraw() {
    if (initialized_) {
        shutdown();
    }
}

void ImmediateDraw::init() {
    if (initialized_) return;

    pool_.init();
    white_texture_id_ = context_.getWhiteTextureId();

    // Reuses the batch shader's default variant — one .esshader, both languages.
    const auto target = resource_manager_.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::BATCH);
    resource::ShaderHandle handle = resource_manager_.createShaderWithBindings(
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", {}, target),
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", {}, target),
        {{0, "a_position"}, {1, "a_color"}, {2, "a_texCoord"}},
        resource_manager_.preferredShaderLanguage());
    batch_shader_ref_ = handle;
    Shader* shader = resource_manager_.getShader(handle);
    if (shader && shader->isValid()) {
        batch_shader_ = shader->handle();
        device_.useProgram(batch_shader_);
        // Immediate draw is single-texture (slot 0), but bind all 8 samplers for parity
        // with the world batch shader.
        for (i32 i = 0; i < 8; ++i) {
            i32 loc = device_.getUniformLocation(batch_shader_, ("u_textures[" + std::to_string(i) + "]").c_str());
            if (loc >= 0) device_.setUniform1i(loc, i);
        }
        device_.useProgram(ShaderHandle::Invalid);

        // The base pipeline: the batch shader, Batch layout, normal blend, depth
        // test off (write on, matching the world batch path), no stencil, no culling.
        // setBlendMode/setDepthTest swap in cached sibling pipelines per state.
        base_desc_ = PipelineDesc{};
        base_desc_.program = batch_shader_;
        base_desc_.vertexLayout = pool_.layoutHandle(LayoutId::Batch);
        base_desc_.blend = BlendMode::Normal;
        base_desc_.blendEnabled = true;
        base_desc_.depthTest = false;
        base_desc_.depthWrite = true;
        base_desc_.stencil = GfxStencilMode::Off;
        base_desc_.cullEnabled = false;
        current_desc_ = base_desc_;
        pipeline_ = device_.createPipeline(current_desc_);
    } else {
        ES_LOG_ERROR("ImmediateDraw: failed to create batch shader");
    }

    initialized_ = true;
}

void ImmediateDraw::shutdown() {
    if (!initialized_) return;
    for (auto& mesh : meshes_) {
        if (mesh.vbo != BufferHandle::Invalid) device_.deleteBuffer(mesh.vbo);
        if (mesh.ebo != BufferHandle::Invalid) device_.deleteBuffer(mesh.ebo);
    }
    meshes_.clear();
    freeMeshes_.clear();
    doomedMeshes_.clear();
    liveMeshes_ = 0;
    if (instanceVbo_ != BufferHandle::Invalid) device_.deleteBuffer(instanceVbo_);
    instanceVbo_ = BufferHandle::Invalid;
    instanceCapacity_ = 0;
    if (instanceLayout_ != VertexLayoutHandle::Invalid) device_.deleteVertexLayout(instanceLayout_);
    instanceLayout_ = VertexLayoutHandle::Invalid;
    instances_.clear();
    instancesUploaded_ = 0;
    pendingRun_ = {};
    pool_.shutdown();
    initialized_ = false;
    ES_LOG_INFO("ImmediateDraw shutdown");
}

void ImmediateDraw::begin(const glm::mat4& viewProjection, i32 viewportWidth, i32 viewportHeight) {
    if (!initialized_) return;

    viewProjection_ = viewProjection;
    viewportWidth_ = static_cast<f32>(std::max(viewportWidth, 1));
    viewportHeight_ = static_cast<f32>(std::max(viewportHeight, 1));

    // The batch shader reads u_projection from the shared FrameConstants UBO; update it
    // for this pass rather than uploading a loose uniform per flush. A camera's, so it
    // is converted for the device — Draw.line3D places geometry in the world.
    context_.updateCameraConstants(viewProjection);
    // A prior phase may have left another pipeline bound; force our pipeline to re-apply.
    device_.invalidatePipelineCache();

    // Near-centre toward the middle through the inverse: one direction that works for
    // both projections, where a perspective camera's own position does not.
    inverseViewProjection_ = glm::inverse(glm::dmat4(viewProjection));
    const glm::dvec4 nearPoint = inverseViewProjection_ * glm::dvec4(0.0, 0.0, -1.0, 1.0);
    const glm::dvec4 midPoint = inverseViewProjection_ * glm::dvec4(0.0, 0.0, 0.0, 1.0);
    const glm::dvec3 forward = glm::dvec3(midPoint) / midPoint.w - glm::dvec3(nearPoint) / nearPoint.w;
    const f64 length = glm::length(forward);
    if (std::isfinite(length) && length > 0.0001) viewForward_ = glm::vec3(forward / length);

    pool_.beginFrame();
    deferredBatches_.clear();
    recordedIndices_ = 0;
    instances_.clear();
    instancesUploaded_ = 0;
    pendingRun_ = {};
    // Last frame's draws are behind us: what was destroyed during it can go now.
    for (const u32 id : doomedMeshes_) {
        ResidentMesh& mesh = meshes_[id - 1];
        if (mesh.vbo != BufferHandle::Invalid) device_.deleteBuffer(mesh.vbo);
        if (mesh.ebo != BufferHandle::Invalid) device_.deleteBuffer(mesh.ebo);
        mesh = {};
        freeMeshes_.push_back(id);
    }
    doomedMeshes_.clear();
    recording_ = false;
    deferredGeometry_ = false;
    currentTexture_ = white_texture_id_;
    pendingGeometry_ = false;
    primitiveCount_ = 0;
    drawCallCount_ = 0;
    inFrame_ = true;

    // Each session starts from the base state; a prior session's blend/depth
    // overrides do not leak across frames.
    dither_ = false;
    ditherPhase_ = false;
    if (!(current_desc_ == base_desc_)) {
        current_desc_ = base_desc_;
        pipeline_ = device_.createPipeline(current_desc_);
    }
}

u32 ImmediateDraw::appendBatch(const BatchVertex* vertices, usize count) {
    if (!dither_) return pool_.appendVertices(LayoutId::Batch, vertices, static_cast<u32>(sizeof(BatchVertex) * count));
    ditherScratch_.assign(vertices, vertices + count);
    const i32 bits = BATCH_DITHER_BIT | (ditherPhase_ ? BATCH_DITHER_PHASE_BIT : 0);
    for (BatchVertex& v : ditherScratch_) v.texIndex = static_cast<f32>(static_cast<i32>(v.texIndex) | bits);
    return pool_.appendVertices(LayoutId::Batch, ditherScratch_.data(), static_cast<u32>(sizeof(BatchVertex) * count));
}

void ImmediateDraw::setBlendMode(BlendMode mode) {
    if (current_desc_.blend == mode) return;
    if (pendingGeometry_ || pendingRun_.count) flush();
    current_desc_.blend = mode;
    pipeline_ = device_.createPipeline(current_desc_);
}

void ImmediateDraw::setDepthTest(bool enabled) {
    setDepthState(enabled, current_desc_.depthWrite);
}

void ImmediateDraw::setDepthState(bool test, bool write) {
    if (current_desc_.depthTest == test && current_desc_.depthWrite == write) return;
    if (pendingGeometry_ || pendingRun_.count) flush();
    current_desc_.depthTest = test;
    current_desc_.depthWrite = write;
    pipeline_ = device_.createPipeline(current_desc_);
}

void ImmediateDraw::flush() {
    if (!initialized_ || !inFrame_) return;
    if (pendingRun_.count) flushRun();
    if (!pendingGeometry_) return;

    if (recording_) {
        const u32 end = pool_.indicesUsed(LayoutId::Batch);
        deferredBatches_.push_back({pipeline_, currentTexture_, recordedIndices_, end - recordedIndices_});
        recordedIndices_ = end;
        pendingGeometry_ = false;
        return;
    }

    pool_.upload();

    device_.setPipeline(pipeline_);
    device_.bindTexture(0, TextureHandle{currentTexture_});

    pool_.bindLayout(LayoutId::Batch);
    device_.drawElements(pool_.indicesUsed(LayoutId::Batch), GfxDataType::UnsignedInt, 0);
    ++drawCallCount_;

    pool_.beginFrame();  // reset staging for the next batch
    pendingGeometry_ = false;
}

void ImmediateDraw::end() {
    if (!inFrame_) return;

    if (recording_) {
        deferEnd();
        flushDeferred();
        return;
    }

    flush();
    // No state restore needed: the next render phase invalidates the pipeline cache and
    // binds its own pipeline, which sets blend/depth/stencil afresh.
    inFrame_ = false;
}

void ImmediateDraw::deferEnd() {
    if (!inFrame_) return;
    if (recording_) flush();
    deferredGeometry_ = pendingGeometry_ || pendingRun_.count || !deferredBatches_.empty();
    recording_ = false;
    inFrame_ = false;
}

ImmediateDraw::DeferredDepthUsage ImmediateDraw::deferredDepthUsage() const {
    DeferredDepthUsage usage;
    if (!deferredGeometry_) return usage;
    for (const auto& batch : deferredBatches_) {
        const auto* pipeline = device_.pipelineDesc(batch.pipeline);
        if (pipeline && pipeline->depthTest) {
            (batch.mesh != 0 ? usage.instanced : usage.streamed) = true;
        }
    }
    return usage;
}

void ImmediateDraw::useDeferredDepthPrograms(ShaderHandle streamed, ShaderHandle instanced) {
    for (auto& batch : deferredBatches_) {
        const auto* pipeline = device_.pipelineDesc(batch.pipeline);
        if (!pipeline || !pipeline->depthTest) continue;
        PipelineDesc depth = *pipeline;
        depth.program = batch.mesh != 0 ? instanced : streamed;
        batch.pipeline = device_.createPipeline(depth);
    }
}

void ImmediateDraw::flushDeferred() {
    flushDeferred(ShaderHandle::Invalid);
}

void ImmediateDraw::flushDeferred(ShaderHandle program) {
    if (!deferredGeometry_) return;
    if (!deferredBatches_.empty()) {
        pool_.upload();
        uploadInstances();
        device_.invalidatePipelineCache();
        for (const auto& batch : deferredBatches_) {
            if (batch.mesh != 0) {
                PipelineHandle pipeline = batch.pipeline;
                if (program != ShaderHandle::Invalid) {
                    if (const PipelineDesc* desc = device_.pipelineDesc(pipeline)) pipeline = instancedPipeline(*desc, true);
                }
                drawRun(pipeline, batch.mesh, batch.firstInstance, batch.instanceCount);
                continue;
            }
            PipelineHandle pipeline = batch.pipeline;
            if (program != ShaderHandle::Invalid) {
                if (const PipelineDesc* desc = device_.pipelineDesc(pipeline)) {
                    PipelineDesc display = *desc;
                    display.program = program;
                    pipeline = device_.createPipeline(display);
                }
            }
            device_.setPipeline(pipeline);
            device_.bindTexture(0, TextureHandle{batch.texture});
            pool_.bindLayout(LayoutId::Batch);
            device_.drawElements(batch.indexCount, GfxDataType::UnsignedInt, batch.firstIndex * sizeof(u32));
            ++drawCallCount_;
        }
        deferredBatches_.clear();
        pool_.beginFrame();
        instances_.clear();
        instancesUploaded_ = 0;
        deferredGeometry_ = false;
        return;
    }
    inFrame_ = true;
    flush();
    inFrame_ = false;
    deferredGeometry_ = false;
}

void ImmediateDraw::useTexture(u32 textureId) {
    // Every batch primitive comes through here: a run of copies before it is drawn first, so the order holds.
    if (pendingRun_.count) flush();
    if (textureId != currentTexture_) {
        if (pendingGeometry_) flush();
        currentTexture_ = textureId;
    }
}

void ImmediateDraw::emitQuad(const glm::vec2& center, const glm::vec2& size, f32 rotation,
                             const glm::vec4& color, u32 textureId,
                             const glm::vec2& uvOffset, const glm::vec2& uvScale) {
    useTexture(textureId);

    const u32 packed = packColor(color);
    const f32 cosR = rotation != 0.0f ? std::cos(rotation) : 1.0f;
    const f32 sinR = rotation != 0.0f ? std::sin(rotation) : 0.0f;

    std::array<BatchVertex, 4> verts{};
    for (u32 i = 0; i < 4; ++i) {
        glm::vec2 scaled = QUAD_LOCAL[i] * size;
        glm::vec2 rotated = rotation != 0.0f
            ? glm::vec2(scaled.x * cosR - scaled.y * sinR, scaled.x * sinR + scaled.y * cosR)
            : scaled;
        // Immediate geometry bypasses the sort key and draws with the depth test
        // off, so it has no depth of its own to carry — it lands on the z=0 plane.
        verts[i].position = glm::vec3(center + rotated, 0.0f);
        verts[i].color = packed;
        verts[i].texCoord = QUAD_UV[i] * uvScale + uvOffset;
    }

    u32 base = appendBatch(verts.data(), verts.size()) / sizeof(BatchVertex);
    u32 idx[6] = { base + 0, base + 1, base + 2, base + 2, base + 3, base + 0 };
    pool_.appendIndices(LayoutId::Batch, idx, 6);
    pendingGeometry_ = true;
}

void ImmediateDraw::emitTriangle(const glm::vec2& p0, const glm::vec2& p1, const glm::vec2& p2,
                                 const glm::vec4& color) {
    useTexture(white_texture_id_);

    const u32 packed = packColor(color);
    std::array<BatchVertex, 3> verts{
        BatchVertex{ {p0, 0.0f}, packed, {0.0f, 0.0f} },
        BatchVertex{ {p1, 0.0f}, packed, {1.0f, 0.0f} },
        BatchVertex{ {p2, 0.0f}, packed, {1.0f, 1.0f} },
    };

    u32 base = appendBatch(verts.data(), verts.size()) / sizeof(BatchVertex);
    u32 idx[3] = { base + 0, base + 1, base + 2 };
    pool_.appendIndices(LayoutId::Batch, idx, 3);
    pendingGeometry_ = true;
}

void ImmediateDraw::line(const glm::vec2& from, const glm::vec2& to,
                         const glm::vec4& color, f32 thickness) {
    if (!inFrame_) return;

    glm::vec2 delta = to - from;
    f32 length = glm::length(delta);
    if (length < 0.0001f) return;

    glm::vec2 dir = delta / length;
    glm::vec2 center = (from + to) * 0.5f;
    f32 angle = std::atan2(dir.y, dir.x);

    emitQuad(center, glm::vec2(length, thickness), angle, color, white_texture_id_);
    ++primitiveCount_;
}

void ImmediateDraw::line3D(const glm::vec3& from, const glm::vec3& to,
                           const glm::vec4& color, f32 thickness) {
    if (!inFrame_) return;

    glm::vec3 clippedFrom = from;
    glm::vec3 clippedTo = to;
    if (!clipLineToNearPlane(clippedFrom, clippedTo, viewProjection_)) return;

    const glm::vec3 delta = clippedTo - clippedFrom;
    const f32 length = glm::length(delta);
    if (length < 0.0001f) return;
    const glm::vec3 dir = delta / length;

    glm::vec3 side = glm::cross(dir, viewForward_);
    f32 sideLength = glm::length(side);
    if (sideLength < 0.0001f) {
        // Looking straight down the line: any perpendicular reads the same.
        side = glm::cross(dir, std::abs(dir.y) < 0.9f ? glm::vec3(0.0f, 1.0f, 0.0f)
                                                      : glm::vec3(1.0f, 0.0f, 0.0f));
        sideLength = glm::length(side);
        if (sideLength < 0.0001f) return;
    }
    side *= (thickness * 0.5f) / sideLength;

    useTexture(white_texture_id_);
    const u32 packed = packColor(color);
    const std::array<BatchVertex, 4> verts{
        BatchVertex{ clippedFrom - side, packed, {0.0f, 0.0f} },
        BatchVertex{ clippedFrom + side, packed, {1.0f, 0.0f} },
        BatchVertex{ clippedTo + side, packed, {1.0f, 1.0f} },
        BatchVertex{ clippedTo - side, packed, {0.0f, 1.0f} },
    };
    const u32 base =
        appendBatch(verts.data(), verts.size()) / sizeof(BatchVertex);
    const u32 idx[6] = { base + 0, base + 1, base + 2, base + 2, base + 3, base + 0 };
    pool_.appendIndices(LayoutId::Batch, idx, 6);
    pendingGeometry_ = true;
    ++primitiveCount_;
}

void ImmediateDraw::line3DScreen(const glm::vec3& from, const glm::vec3& to,
                                 const glm::vec4& color, f32 thickness) {
    if (!inFrame_ || !(thickness > 0.0f)) return;

    glm::vec3 clippedFrom = from;
    glm::vec3 clippedTo = to;
    if (!clipLineToNearPlane(clippedFrom, clippedTo, viewProjection_)) return;

    const glm::vec4 clipFrom = viewProjection_ * glm::vec4(clippedFrom, 1.0f);
    const glm::vec4 clipTo = viewProjection_ * glm::vec4(clippedTo, 1.0f);
    if (std::abs(clipFrom.w) < 1e-9f || std::abs(clipTo.w) < 1e-9f) return;
    const glm::vec2 ndcFrom = glm::vec2(clipFrom) / clipFrom.w;
    const glm::vec2 ndcTo = glm::vec2(clipTo) / clipTo.w;
    const glm::vec2 pixelDelta{
        (ndcTo.x - ndcFrom.x) * viewportWidth_,
        (ndcTo.y - ndcFrom.y) * viewportHeight_,
    };
    const f32 pixelLength = glm::length(pixelDelta);
    if (!(pixelLength > 1e-6f) || !std::isfinite(pixelLength)) return;
    const glm::vec2 normal{-pixelDelta.y / pixelLength, pixelDelta.x / pixelLength};
    const glm::vec2 ndcOffset{
        normal.x * thickness / viewportWidth_,
        normal.y * thickness / viewportHeight_,
    };

    std::array<glm::vec3, 4> points;
    if (!screenOffsetPoint(inverseViewProjection_, clippedFrom, clipFrom.w, -ndcOffset, points[0]) ||
        !screenOffsetPoint(inverseViewProjection_, clippedFrom, clipFrom.w, ndcOffset, points[1]) ||
        !screenOffsetPoint(inverseViewProjection_, clippedTo, clipTo.w, ndcOffset, points[2]) ||
        !screenOffsetPoint(inverseViewProjection_, clippedTo, clipTo.w, -ndcOffset, points[3])) {
        return;
    }
    const u32 packed = packColor(color);
    const std::array<BatchVertex, 4> verts{
        BatchVertex{ points[0], packed, {0.0f, 0.0f} },
        BatchVertex{ points[1], packed, {1.0f, 0.0f} },
        BatchVertex{ points[2], packed, {1.0f, 1.0f} },
        BatchVertex{ points[3], packed, {0.0f, 1.0f} },
    };

    useTexture(white_texture_id_);
    const u32 base =
        appendBatch(verts.data(), verts.size()) / sizeof(BatchVertex);
    const u32 idx[6] = { base + 0, base + 1, base + 2, base + 2, base + 3, base + 0 };
    pool_.appendIndices(LayoutId::Batch, idx, 6);
    pendingGeometry_ = true;
    ++primitiveCount_;
}

void ImmediateDraw::line3DScreenOffset(const glm::vec3& anchor,
                                       const glm::vec2& fromOffset,
                                       const glm::vec2& toOffset,
                                       const glm::vec4& color, f32 thickness) {
    if (!inFrame_ || !(thickness > 0.0f)) return;

    const glm::vec4 clipAnchor = viewProjection_ * glm::vec4(anchor, 1.0f);
    if (!std::isfinite(clipAnchor.x) || !std::isfinite(clipAnchor.y)
        || !std::isfinite(clipAnchor.z) || !std::isfinite(clipAnchor.w)
        || std::abs(clipAnchor.w) < 1e-9f || clipAnchor.z + clipAnchor.w < 0.0f) {
        return;
    }

    glm::vec3 from;
    glm::vec3 to;
    const glm::vec2 pixelsToNdc{2.0f / viewportWidth_, 2.0f / viewportHeight_};
    if (!screenOffsetPoint(inverseViewProjection_, anchor, clipAnchor.w, fromOffset * pixelsToNdc, from)
        || !screenOffsetPoint(inverseViewProjection_, anchor, clipAnchor.w, toOffset * pixelsToNdc, to)) return;
    line3DScreen(from, to, color, thickness);
}

void ImmediateDraw::polyline(std::span<const glm::vec2> vertices,
                             const glm::vec4& color, f32 thickness, bool closed) {
    if (!inFrame_ || vertices.size() < 2) return;

    for (size_t i = 0; i < vertices.size() - 1; ++i) {
        line(vertices[i], vertices[i + 1], color, thickness);
    }
    if (closed && vertices.size() > 2) {
        line(vertices.back(), vertices.front(), color, thickness);
    }
}

void ImmediateDraw::rect(const glm::vec2& position, const glm::vec2& size,
                         const glm::vec4& color, bool filled) {
    if (!inFrame_) return;

    if (filled) {
        emitQuad(position, size, 0.0f, color, white_texture_id_);
        ++primitiveCount_;
    } else {
        rectOutline(position, size, color, 1.0f);
    }
}

void ImmediateDraw::rectOutline(const glm::vec2& position, const glm::vec2& size,
                                const glm::vec4& color, f32 thickness) {
    if (!inFrame_) return;

    f32 halfW = size.x * 0.5f;
    f32 halfH = size.y * 0.5f;

    glm::vec2 tl(position.x - halfW, position.y + halfH);
    glm::vec2 tr(position.x + halfW, position.y + halfH);
    glm::vec2 br(position.x + halfW, position.y - halfH);
    glm::vec2 bl(position.x - halfW, position.y - halfH);

    line(tl, tr, color, thickness);
    line(tr, br, color, thickness);
    line(br, bl, color, thickness);
    line(bl, tl, color, thickness);
}

void ImmediateDraw::circle(const glm::vec2& center, f32 radius,
                           const glm::vec4& color, bool filled, i32 segments) {
    if (!inFrame_ || segments < 3) return;

    if (filled) {
        for (i32 i = 0; i < segments; ++i) {
            f32 a1 = static_cast<f32>(i) / static_cast<f32>(segments) * glm::two_pi<f32>();
            f32 a2 = static_cast<f32>(i + 1) / static_cast<f32>(segments) * glm::two_pi<f32>();
            glm::vec2 p1 = center + glm::vec2(std::cos(a1), std::sin(a1)) * radius;
            glm::vec2 p2 = center + glm::vec2(std::cos(a2), std::sin(a2)) * radius;
            emitTriangle(center, p1, p2, color);
            ++primitiveCount_;
        }
    } else {
        circleOutline(center, radius, color, 1.0f, segments);
    }
}

void ImmediateDraw::circleOutline(const glm::vec2& center, f32 radius,
                                  const glm::vec4& color, f32 thickness, i32 segments) {
    if (!inFrame_ || segments < 3) return;

    for (i32 i = 0; i < segments; ++i) {
        f32 a1 = static_cast<f32>(i) / static_cast<f32>(segments) * glm::two_pi<f32>();
        f32 a2 = static_cast<f32>(i + 1) / static_cast<f32>(segments) * glm::two_pi<f32>();
        glm::vec2 p1 = center + glm::vec2(std::cos(a1), std::sin(a1)) * radius;
        glm::vec2 p2 = center + glm::vec2(std::cos(a2), std::sin(a2)) * radius;
        line(p1, p2, color, thickness);
    }
}

void ImmediateDraw::polygon(std::span<const glm::vec2> vertices, const glm::vec4& color) {
    if (!inFrame_ || vertices.size() < 3) return;

    for (size_t i = 1; i + 1 < vertices.size(); ++i) {
        emitTriangle(vertices[0], vertices[i], vertices[i + 1], color);
        ++primitiveCount_;
    }
}

void ImmediateDraw::triangles(const f32* positions, u32 vertexCount, const f32* colors, const u32* indices, u32 indexCount,
                              const glm::vec4& tint, const f32 xform[6]) {
    if (!inFrame_ || !positions || !indices || vertexCount == 0 || indexCount < 3) return;
    const u32 used = indexCount - indexCount % 3;
    // Checked before anything is written: an index past the vertices would read whatever the batch holds there.
    for (u32 i = 0; i < used; ++i) {
        if (indices[i] >= vertexCount) return;
    }
    useTexture(white_texture_id_);

    const u32 packedTint = packColor(tint);
    const auto* srgb = colors && (packedTint & 0xFFFFFFu) != 0xFFFFFFu && resource::ShaderParser::linearColorSpace()
        ? &mip::mipSrgbTables() : nullptr;
    triangleVertices_.resize(vertexCount);
    for (u32 v = 0; v < vertexCount; ++v) {
        const f32 x = positions[v * 2], y = positions[v * 2 + 1];
        u32 colour = packedTint;
        if (colors) {
            const glm::vec4 vertex = glm::make_vec4(colors + v * 4);
            colour = srgb
                ? linearTintRgb(packColor(vertex), packedTint, *srgb) | packColor(0, 0, 0, vertex.a * tint.a)
                : packColor(vertex * tint);
        }
        triangleVertices_[v] = BatchVertex{
            {xform[0] * x + xform[2] * y + xform[4], xform[1] * x + xform[3] * y + xform[5], 0.0f},
            colour,
            {0.0f, 0.0f},
        };
    }
    const u32 base = appendBatch(triangleVertices_.data(), vertexCount) / sizeof(BatchVertex);
    triangleIndices_.resize(used);
    for (u32 i = 0; i < used; ++i) triangleIndices_[i] = base + indices[i];
    pool_.appendIndices(LayoutId::Batch, triangleIndices_.data(), used);
    pendingGeometry_ = true;
    primitiveCount_ += used / 3;
}

u32 ImmediateDraw::createShape(const f32* positions, u32 vertexCount, const f32* colors, const u32* indices, u32 indexCount) {
    if (!initialized_ || !positions || !indices || vertexCount == 0 || indexCount < 3) return 0;
    const u32 used = indexCount - indexCount % 3;
    for (u32 i = 0; i < used; ++i) {
        if (indices[i] >= vertexCount) return 0;
    }
    std::vector<BatchVertex> vertices(vertexCount);
    for (u32 v = 0; v < vertexCount; ++v) {
        const u32 colour = colors
            ? packColor(colors[v * 4], colors[v * 4 + 1], colors[v * 4 + 2], colors[v * 4 + 3])
            : 0xFFFFFFFFu;
        vertices[v] = BatchVertex{{positions[v * 2], positions[v * 2 + 1], 0.0f}, colour, {0.0f, 0.0f}};
    }
    ResidentMesh mesh;
    mesh.vbo = device_.createBuffer({GfxBufferUsage::Vertex, static_cast<u32>(sizeof(BatchVertex) * vertexCount), false},
                                    GfxContent::retained(), vertices.data());
    mesh.ebo = device_.createBuffer({GfxBufferUsage::Index, static_cast<u32>(sizeof(u32) * used), false},
                                    GfxContent::retained(), indices);
    if (mesh.vbo == BufferHandle::Invalid || mesh.ebo == BufferHandle::Invalid) {
        if (mesh.vbo != BufferHandle::Invalid) device_.deleteBuffer(mesh.vbo);
        if (mesh.ebo != BufferHandle::Invalid) device_.deleteBuffer(mesh.ebo);
        return 0;
    }
    mesh.indexCount = used;
    mesh.live = true;
    u32 id;
    if (!freeMeshes_.empty()) {
        id = freeMeshes_.back();
        freeMeshes_.pop_back();
        meshes_[id - 1] = mesh;
    } else {
        meshes_.push_back(mesh);
        id = static_cast<u32>(meshes_.size());
    }
    ++liveMeshes_;
    return id;
}

void ImmediateDraw::destroyMesh(u32 id) {
    if (id == 0 || id > meshes_.size() || !meshes_[id - 1].live) return;
    meshes_[id - 1].live = false;
    --liveMeshes_;
    doomedMeshes_.push_back(id);
}

void ImmediateDraw::drawMesh(u32 id, const glm::vec4& tint, const f32 xform[6]) {
    if (!inFrame_ || id == 0 || id > meshes_.size() || !meshes_[id - 1].live) return;
    // What was drawn before keeps its place: the batch so far, or a run of another mesh, goes first.
    if (pendingGeometry_ || (pendingRun_.count && pendingRun_.mesh != id)) flush();
    if (pendingRun_.count == 0) pendingRun_ = {id, static_cast<u32>(instances_.size()), 0};
    InstanceRecord record;
    std::copy(xform, xform + 6, record.xform);
    record.tint = packColor(tint);
    instances_.push_back(record);
    ++pendingRun_.count;
    primitiveCount_ += meshes_[id - 1].indexCount / 3;
}

void ImmediateDraw::drawMeshMany(u32 id, const void* records, u32 count) {
    if (!inFrame_ || !records || count == 0 || id == 0 || id > meshes_.size() || !meshes_[id - 1].live) return;
    if (pendingGeometry_ || (pendingRun_.count && pendingRun_.mesh != id)) flush();
    const usize first = instances_.size();
    if (pendingRun_.count == 0) pendingRun_ = {id, static_cast<u32>(first), 0};
    instances_.resize(first + count);
    std::memcpy(instances_.data() + first, records, sizeof(InstanceRecord) * count);
    pendingRun_.count += count;
    primitiveCount_ += (meshes_[id - 1].indexCount / 3) * count;
}

void ImmediateDraw::flushRun() {
    const Run run = pendingRun_;
    pendingRun_ = {};
    if (run.count == 0) return;
    const PipelineHandle pipeline = instancedPipeline(current_desc_, false);
    if (pipeline == PipelineHandle::Invalid) return;
    if (recording_) {
        deferredBatches_.push_back({pipeline, white_texture_id_, 0, 0, run.mesh, run.first, run.count});
        return;
    }
    uploadInstances();
    drawRun(pipeline, run.mesh, run.first, run.count);
}

void ImmediateDraw::uploadInstances() {
    const u32 used = static_cast<u32>(instances_.size());
    if (used == instancesUploaded_) return;
    constexpr u32 stride = sizeof(InstanceRecord);
    if (used > instanceCapacity_) {
        // Doubling, as the batch stream grows; the whole frame goes up again, since the store is made anew.
        instanceCapacity_ = std::max({used, instanceCapacity_ * 2, INITIAL_INSTANCE_RECORDS});
        if (instanceVbo_ == BufferHandle::Invalid) {
            instanceVbo_ = device_.createBuffer({GfxBufferUsage::Vertex, instanceCapacity_ * stride, true},
                                                GfxContent::transient(), nullptr);
        } else {
            device_.resizeBuffer(instanceVbo_, instanceCapacity_ * stride, nullptr);
        }
        instancesUploaded_ = 0;
    }
    // Only what is new, at its own offset: a run already drawn keeps reading the records it was drawn with.
    device_.updateBuffer(instanceVbo_, instancesUploaded_ * stride, instances_.data() + instancesUploaded_,
                         (used - instancesUploaded_) * stride);
    instancesUploaded_ = used;
}

void ImmediateDraw::drawRun(PipelineHandle pipeline, u32 id, u32 first, u32 count) {
    if (pipeline == PipelineHandle::Invalid || id == 0 || id > meshes_.size() || instanceVbo_ == BufferHandle::Invalid) return;
    const ResidentMesh& mesh = meshes_[id - 1];
    if (mesh.vbo == BufferHandle::Invalid) return;
    device_.setPipeline(pipeline);
    device_.bindTexture(0, TextureHandle{white_texture_id_});
    device_.setVertexBuffer(0, mesh.vbo, 0);
    // GLES3 has no baseInstance: the run's first record is where the instance stream is bound from.
    device_.setVertexBuffer(1, instanceVbo_, first * static_cast<u32>(sizeof(InstanceRecord)));
    device_.setIndexBuffer(mesh.ebo);
    device_.drawElementsInstanced(mesh.indexCount, GfxDataType::UnsignedInt, 0, count);
    ++drawCallCount_;
}

resource::ShaderHandle ImmediateDraw::compileVariant(const std::vector<std::string>& features) {
    const auto target = resource_manager_.preferredShaderTarget();
    auto parsed = resource::ShaderParser::parse(ShaderEmbeds::BATCH);
    resource::ShaderHandle handle = resource_manager_.createShaderWithBindings(
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Vertex, "", features, target),
        resource::ShaderParser::assembleStage(parsed, resource::ShaderStage::Fragment, "", features, target),
        {{0, "a_position"}, {1, "a_color"}, {2, "a_texCoord"}},
        resource_manager_.preferredShaderLanguage());
    Shader* shader = resource_manager_.getShader(handle);
    if (!shader || !shader->isValid()) {
        ES_LOG_ERROR("ImmediateDraw: failed to create the instanced batch shader");
        return {};
    }
    if (shader->language() == GfxShaderLanguage::GLSL_ES300) shader->whenLinked([](Shader& s) {
        s.bind();
        for (i32 i = 0; i < 8; ++i) s.setUniform("u_textures[" + std::to_string(i) + "]", i);
        s.unbind();
    });
    return handle;
}

PipelineHandle ImmediateDraw::instancedPipeline(const PipelineDesc& state, bool display) {
    // A colour-space flip changes what the variants assemble to: compile them again for the new one.
    const bool linear = resource::ShaderParser::linearColorSpace();
    if (linear != instancedLinear_) {
        instancedLinear_ = linear;
        instancedCompiled_ = instancedDisplayCompiled_ = false;
    }
    if (!instancedCompiled_) {
        instancedCompiled_ = true;
        instancedShader_ = compileVariant({"INSTANCED"});
    }
    if (display && !instancedDisplayCompiled_) {
        instancedDisplayCompiled_ = true;
        instancedDisplayShader_ = compileVariant({"INSTANCED", "DISPLAY_OUTPUT"});
    }
    Shader* shader = resource_manager_.getShader(display ? instancedDisplayShader_ : instancedShader_);
    if (!shader || !shader->isValid()) return PipelineHandle::Invalid;
    if (instanceLayout_ == VertexLayoutHandle::Invalid) {
        // Slot 0: the mesh's own BatchVertex vertices, read as the batch stream's are. Slot 1: one record a copy.
        VertexLayoutDesc desc;
        desc.attributeCount = 8;
        desc.strides[0] = sizeof(BatchVertex);
        desc.strides[1] = sizeof(InstanceRecord);
        desc.instanceStep[1] = true;
        desc.attributes[0] = {0, 3, GfxDataType::Float, false, 0, 0};
        desc.attributes[1] = {1, 4, GfxDataType::UnsignedByte, true, 12, 0};
        desc.attributes[2] = {2, 2, GfxDataType::Float, false, 16, 0};
        desc.attributes[3] = {3, 1, GfxDataType::Float, false, 24, 0};
        desc.attributes[4] = {4, 1, GfxDataType::Float, false, 28, 0};
        desc.attributes[5] = {5, 4, GfxDataType::Float, false, 0, 1};
        desc.attributes[6] = {6, 2, GfxDataType::Float, false, 16, 1};
        desc.attributes[7] = {7, 4, GfxDataType::UnsignedByte, true, 24, 1};
        instanceLayout_ = device_.createVertexLayout(desc);
    }
    PipelineDesc desc = state;
    desc.program = shader->handle();
    desc.vertexLayout = instanceLayout_;
    return device_.createPipeline(desc);
}

void ImmediateDraw::texture(const glm::vec2& position, const glm::vec2& size,
                            u32 textureId, const glm::vec4& tint) {
    if (!inFrame_) return;
    emitQuad(position, size, 0.0f, tint, textureId);
    ++primitiveCount_;
}

void ImmediateDraw::textureRotated(const glm::vec2& position, const glm::vec2& size,
                                   f32 rotation, u32 textureId, const glm::vec4& tint) {
    if (!inFrame_) return;
    emitQuad(position, size, rotation, tint, textureId);
    ++primitiveCount_;
}

}  // namespace esengine
