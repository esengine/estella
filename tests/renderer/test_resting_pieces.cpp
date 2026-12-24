// Meshes at rest: the records kept in video memory, the blocks they are laid in, and that a scene drawn from them is the scene
// drawn mesh by mesh. The device below reads each draw's records as the vertex shader does, from what was really uploaded.
#include "MockGfxDevice.hpp"
#include "esengine/core/FrameProfiler.hpp"
#include "esengine/ecs/Registry.hpp"
#include "esengine/ecs/components/Light.hpp"
#include "esengine/ecs/components/MeshRenderer.hpp"
#include "esengine/ecs/components/Occluder.hpp"
#include "esengine/ecs/components/SortingGroup.hpp"
#include "esengine/ecs/components/Transform.hpp"
#include "esengine/renderer/RenderOrigin.hpp"
#include "esengine/renderer/draw/RestingPieces.hpp"
#include "esengine/renderer/frame/OcclusionView.hpp"
#include "esengine/renderer/frame/PlacementCull.hpp"
#include "esengine/renderer/frame/PostProcessPipeline.hpp"
#include "esengine/renderer/frame/RenderContext.hpp"
#include "esengine/renderer/frame/RenderFrame.hpp"
#include "esengine/renderer/plugins/MeshPlugin.hpp"
#include "esengine/renderer/rhi/ResidentRecords.hpp"
#include "esengine/renderer/store/InstanceConstants.hpp"
#include "esengine/renderer/store/LightConstants.hpp"
#include "esengine/renderer/store/MaterialStore.hpp"
#include "esengine/renderer/store/ProbeConstants.hpp"
#include "esengine/resource/ResourceManager.hpp"

#include <glm/gtc/matrix_transform.hpp>

#include <algorithm>
#include <bit>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <map>
#include <memory>
#include <random>
#include <string>
#include <unordered_map>
#include <vector>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

namespace {

/** A device that keeps what is uploaded, and answers each instanced draw with the records and light its vertices would read. */
struct ReadingDevice : MockGfxDevice {
    struct Drawn {
        u32 indexCount;
        bool colour;
        std::array<u8, MESH_INSTANCE_STRIDE> record;
        std::array<u8, sizeof(ProbeConstants)> light;
        bool operator<(const Drawn& o) const {
            if (indexCount != o.indexCount) return indexCount < o.indexCount;
            if (colour != o.colour) return colour < o.colour;
            const int records = std::memcmp(record.data(), o.record.data(), record.size());
            return records != 0 ? records < 0 : std::memcmp(light.data(), o.light.data(), light.size()) < 0;
        }
        bool operator==(const Drawn& o) const { return !(*this < o) && !(o < *this); }
    };
    std::vector<Drawn> drawn;
    u32 calls = 0;
    u32 recordBytes = 0;
    bool misread = false;

    /** The light block as it was last bound: what the shader reads the shadow maps through. */
    LightConstants lights() const {
        LightConstants out{};
        const auto at = ranges_.find(LIGHT_CONSTANTS_BINDING);
        const auto bytes = at == ranges_.end() ? buffers_.end() : buffers_.find(at->second.buffer);
        if (bytes == buffers_.end() || bytes->second.size() < at->second.offset + sizeof(out)) return out;
        std::memcpy(&out, bytes->second.data() + at->second.offset, sizeof(out));
        return out;
    }

    void bindTexture(u32 unit, TextureHandle texture) override {
        MockGfxDevice::bindTexture(unit, texture);
        if (unit == MESH_INSTANCE_TEXTURE_UNIT) records_ = static_cast<u32>(texture);
    }
    void backendSetUniformBuffer(u32 slot, BufferHandle buffer, u32 offset, u32 size) override {
        MockGfxDevice::backendSetUniformBuffer(slot, buffer, offset, size);
        ranges_[slot] = {static_cast<u32>(buffer), offset};
    }
    void drawElementsInstanced(u32 indexCount, GfxDataType type, u32 at, u32 instances) override {
        MockGfxDevice::drawElementsInstanced(indexCount, type, at, instances);
        ++calls;
        read(indexCount, instances, 0);
    }
    void drawElementsInstancedIndirect(GfxDataType type, BufferHandle buffer, u32 offset) override {
        MockGfxDevice::drawElementsInstancedIndirect(type, buffer, offset);
        ++calls;
        const auto args = at<glm::uvec2>(buffer, offset);
        read(args.x, args.y, 0);
    }
    void drawElementsInstancedMulti(GfxDataType, const u32* counts, const u32*, const u32* instances, u32 drawCount) override {
        ++calls;
        for (u32 k = 0; k < drawCount; ++k) read(counts[k], instances[k], k);
    }

protected:
    bool backendCreateCompute(u32 id, const GfxComputeSource& source, std::string* log) override {
        kernels_[id] = source.entry;
        return MockGfxDevice::backendCreateCompute(id, source, log);
    }
    /**
     * PlacementCull's kernels over the tables it writes for them: which records they read, where they put them, and what they are told of
     * the frustum and of what blocks the view. A sun's casters are asked no more than that, so more of them are drawn than need be. The
     * shader's own arithmetic is checked against pixels (tools/renderScenes.mjs).
     */
    bool backendDispatchCompute(u32 id, const GfxComputeBinding* bindings, u32 count, u32 groups, u32 y, u32 z) override {
        const auto bound = [&](u32 binding) -> const GfxComputeBinding& {
            const auto* found = std::find_if(bindings, bindings + count, [&](const GfxComputeBinding& b) { return b.binding == binding; });
            if (found == bindings + count) { misread = true; return bindings[0]; }
            return *found;
        };
        const auto row = [&]<typename T>(u32 binding, u32 index, T) -> T {
            return at<T>(bound(binding).buffer, bound(binding).offset + index * static_cast<u32>(sizeof(T)));
        };
        const auto put = [&]<typename T>(u32 binding, u32 index, const T& value) {
            auto& bytes = buffers_[static_cast<u32>(bound(binding).buffer)];
            const usize to = static_cast<usize>(index) * sizeof(T);
            if (to + sizeof(T) > bytes.size()) { misread = true; return; }
            std::memcpy(bytes.data() + to, &value, sizeof(T));
        };
        struct SetRow { glm::vec4 distances; glm::uvec4 said; glm::uvec4 segments; };
        struct ViewRow { glm::vec4 planes[6]; glm::vec4 eye; glm::vec4 receivers[6]; glm::vec4 ray; glm::vec4 reach; glm::mat4 project; glm::vec4 grid; };
        const std::string& entry = kernels_[id];
        const u32 first = entry == "tally" ? 0u : row(0, 0, glm::uvec4{}).x;
        for (u32 g = 0; g < groups; ++g) {
            if (entry == "tally") {
                const glm::uvec4 draw = row(6, g, glm::uvec4{});
                u32 drawn = 0;
                for (u32 k = 0; k < draw.y; ++k) {
                    glm::uvec4 segment = row(5, draw.x + k, glm::uvec4{});
                    segment.z = draw.z + drawn;
                    drawn += static_cast<u32>(std::popcount(segment.x) + std::popcount(segment.y));
                    put(5, draw.x + k, segment);
                }
                put(7, g * 5 + 1, drawn);
                continue;
            }
            const glm::uvec4 chunk = row(4, first + g, glm::uvec4{});
            const SetRow set = row(3, chunk.w, SetRow{});
            const u32 segmentAt = set.segments.x + (chunk.y >> 6);
            if (entry == "mark") {
                glm::uvec4 picked(0u);
                const ViewRow view = row(9, set.said.w, ViewRow{});
                OcclusionView blocked;
                if (view.grid.x > 0.0f && (set.said.z & 4u) != 0) {
                    const u32 cells = static_cast<u32>(view.grid.x * view.grid.x);
                    std::vector<f32> nearest(cells);
                    for (u32 i = 0; i < cells; ++i) nearest[i] = row(10, static_cast<u32>(view.grid.w) + i, 0.0f);
                    blocked.setSize(static_cast<u32>(view.grid.x));
                    blocked.begin(view.project, view.grid.z > 0.0f ? glm::vec4(view.grid.z, 1e6f, 1.0f, 0.0f) : glm::vec4(0.0f));
                    blocked.takeCells(nearest.data(), cells);
                    blocked.finish();
                }
                for (u32 i = 0; i < chunk.z; ++i) {
                    const PlacementBounds box = row(1, chunk.x + i, PlacementBounds{});
                    const bool seen = std::none_of(std::begin(view.planes), std::end(view.planes), [&](const glm::vec4& plane) {
                        return glm::dot(glm::vec3(plane), glm::vec3(box.centreRadius)) + plane.w
                             < -glm::dot(glm::vec3(box.half), glm::abs(glm::vec3(plane)));
                    });
                    if (seen && !blocked.hidden(glm::vec3(box.centreRadius), glm::vec3(box.half))) picked[static_cast<glm::length_t>(i >> 5)] |= 1u << (i & 31u);
                }
                put(5, segmentAt, picked);
                continue;
            }
            const glm::uvec4 segment = row(5, segmentAt, glm::uvec4{});
            u32 to = segment.z;
            for (u32 i = 0; i < chunk.z; ++i) {
                if ((segment[static_cast<glm::length_t>(i >> 5)] >> (i & 31u) & 1u) == 0) continue;
                std::array<u8, MESH_INSTANCE_STRIDE> record{};
                const GfxComputeBinding& from = bound(2);
                if (from.kind == GfxComputeBinding::Kind::Texture) {
                    const std::vector<u8>& texels = textures_[static_cast<u32>(from.texture)].bytes;
                    if ((static_cast<usize>(chunk.x) + i + 1) * MESH_INSTANCE_STRIDE > texels.size()) { misread = true; continue; }
                    std::memcpy(record.data(), texels.data() + static_cast<usize>(chunk.x + i) * MESH_INSTANCE_STRIDE, MESH_INSTANCE_STRIDE);
                } else {
                    record = row(2, chunk.x + i, record);
                }
                std::vector<u8>& target = textures_[static_cast<u32>(bound(8).texture)].bytes;
                if ((static_cast<usize>(to) + 1) * MESH_INSTANCE_STRIDE > target.size()) { misread = true; continue; }
                std::memcpy(target.data() + static_cast<usize>(to++) * MESH_INSTANCE_STRIDE, record.data(), MESH_INSTANCE_STRIDE);
            }
        }
        return MockGfxDevice::backendDispatchCompute(id, bindings, count, groups, y, z);
    }
    bool backendCreateTexture(u32 id, const TextureDesc& desc, const void* pixels) override {
        if (desc.format == GfxPixelFormat::RGBA32F) {
            Texels& texels = textures_[id];
            texels = {desc.width, std::vector<u8>(static_cast<usize>(desc.width) * desc.height * 16)};
            if (pixels) std::memcpy(texels.bytes.data(), pixels, texels.bytes.size());
            if (pixels) recordBytes += static_cast<u32>(texels.bytes.size());
        }
        return MockGfxDevice::backendCreateTexture(id, desc, pixels);
    }
    bool backendUpdateTexture(u32 id, i32 x, i32 y, u32 width, u32 height, const void* pixels, bool flip) override {
        const auto found = textures_.find(id);
        if (found != textures_.end()) {
            Texels& texels = found->second;
            for (u32 row = 0; row < height; ++row) {
                std::memcpy(texels.bytes.data() + ((static_cast<usize>(y) + row) * texels.width + static_cast<usize>(x)) * 16,
                            static_cast<const u8*>(pixels) + static_cast<usize>(row) * width * 16, static_cast<usize>(width) * 16);
            }
            recordBytes += width * height * 16;
        }
        return MockGfxDevice::backendUpdateTexture(id, x, y, width, height, pixels, flip);
    }
    void backendDeleteTexture(u32 id) override {
        textures_.erase(id);
        MockGfxDevice::backendDeleteTexture(id);
    }
    bool backendCreateBuffer(u32 id, const BufferDesc& desc, const void* data) override {
        auto& bytes = buffers_[id];
        bytes.assign(desc.size, 0);
        if (data) std::memcpy(bytes.data(), data, desc.size);
        return MockGfxDevice::backendCreateBuffer(id, desc, data);
    }
    void backendUpdateBuffer(u32 id, u32 offset, const void* data, u32 size) override {
        auto& bytes = buffers_[id];
        if (bytes.size() < static_cast<usize>(offset) + size) bytes.resize(static_cast<usize>(offset) + size);
        std::memcpy(bytes.data() + offset, data, size);
        MockGfxDevice::backendUpdateBuffer(id, offset, data, size);
    }
    void backendResizeBuffer(u32 id, const BufferDesc& desc, const void* data) override {
        auto& bytes = buffers_[id];
        bytes.assign(desc.size, 0);
        if (data) std::memcpy(bytes.data(), data, desc.size);
        MockGfxDevice::backendResizeBuffer(id, desc, data);
    }

private:
    struct Texels { u32 width; std::vector<u8> bytes; };
    struct Range { u32 buffer = 0; u32 offset = 0; };

    template <typename T>
    T at(BufferHandle buffer, u32 offset) {
        T out{};
        const auto found = buffers_.find(static_cast<u32>(buffer));
        if (found == buffers_.end() || found->second.size() < offset + sizeof(T)) { misread = true; return out; }
        std::memcpy(&out, found->second.data() + offset, sizeof(T));
        return out;
    }

    void read(u32 indexCount, u32 instances, u32 drawId) {
        const Range at = ranges_[INSTANCE_CONSTANTS_BINDING];
        const auto constants = buffers_.find(at.buffer);
        const auto texture = textures_.find(records_);
        if (constants == buffers_.end() || constants->second.size() < at.offset + sizeof(InstanceConstants) || texture == textures_.end()) {
            misread = true;
            return;
        }
        u32 entry = 0;
        std::memcpy(&entry, constants->second.data() + at.offset, 4);
        const std::vector<u8>& texels = texture->second.bytes;
        glm::vec4 said(0.0f);
        if ((static_cast<usize>(entry) + drawId + 1) * 16 > texels.size()) { misread = true; return; }
        std::memcpy(&said, texels.data() + (static_cast<usize>(entry) + drawId) * 16, 16);
        for (u32 i = 0; i < instances; ++i) {
            Drawn one{indexCount, lastPipelineDesc.colorWrite, {}, {}};
            const usize from = (static_cast<usize>(said.x) + i) * MESH_INSTANCE_STRIDE;
            if (from + MESH_INSTANCE_STRIDE > texels.size()) { misread = true; return; }
            std::memcpy(one.record.data(), texels.data() + from, MESH_INSTANCE_STRIDE);
            const Range probes = ranges_[PROBE_CONSTANTS_BINDING];
            const auto lights = buffers_.find(probes.buffer);
            const usize slot = probes.offset + (static_cast<usize>(said.y) + i) * sizeof(ProbeConstants);
            if (lights != buffers_.end() && slot + sizeof(ProbeConstants) <= lights->second.size()) {
                std::memcpy(one.light.data(), lights->second.data() + slot, sizeof(ProbeConstants));
            }
            drawn.push_back(one);
        }
    }

    std::unordered_map<u32, Texels> textures_;
    std::unordered_map<u32, std::vector<u8>> buffers_;
    std::map<u32, Range> ranges_;
    std::unordered_map<u32, std::string> kernels_;
    u32 records_ = 0;
};

struct Vertex { f32 x, y, z, nx, ny, nz, u, v; };

resource::MeshHandle makeBox(resource::ResourceManager& resources, u32 indexCount = 36, bool bakedUv = false, f32 size = 1.0f) {
    const f32 s = size;
    const Vertex verts[8] = {
        {-s, -s, -s, 0, 1, 0, 0, 0}, {s, -s, -s, 0, 1, 0, 1, 0}, {s, s, -s, 0, 1, 0, 1, 1}, {-s, s, -s, 0, 1, 0, 0, 1},
        {-s, -s, s, 0, 1, 0, 0, 0},  {s, -s, s, 0, 1, 0, 1, 0},  {s, s, s, 0, 1, 0, 1, 1},  {-s, s, s, 0, 1, 0, 0, 1},
    };
    const u32 indices[36] = {0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
                             3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2};
    const GfxVertexAttribute channels[3] = {
        {0, 3, GfxDataType::Float, false, 0, 0},
        {static_cast<u32>(MeshChannel::Normal), 3, GfxDataType::Float, false, 12, 0},
        {static_cast<u32>(MeshChannel::TexCoord1), 2, GfxDataType::Float, false, 24, 0},
    };
    std::vector<u32> drawn(indexCount);
    for (u32 i = 0; i < indexCount; ++i) drawn[i] = indices[i % 36];
    return resources.createMesh(ConstSpan<u8>(reinterpret_cast<const u8*>(verts), sizeof(verts)), ConstSpan<u32>(drawn.data(), indexCount),
                                ConstSpan<GfxVertexAttribute>(channels, bakedUv ? 3 : 2), sizeof(Vertex), glm::vec3(-s), glm::vec3(s),
                                MeshRecovery::HostOnly);
}

f64 counter(const char* name) {
    const std::string json = FrameProfiler::get().lastCountersJson();
    const std::string key = std::string("\"") + name + "\":";
    const usize at = json.find(key);
    return at == std::string::npos ? -1.0 : std::atof(json.c_str() + at + key.size());
}

glm::mat4 cameraAt(const glm::vec3& eye) {
    const glm::mat4 proj = glm::perspective(glm::radians(60.0f), 1.0f, 0.5f, 400.0f);
    return proj * glm::lookAt(eye, eye + glm::vec3(0.0f, -0.6f, -1.0f), glm::vec3(0.0f, 1.0f, 0.0f));
}

/** A base of its own: device, registry and frame, built the same way every time, so that two of them draw the same bytes. */
struct Base {
    ReadingDevice device;
    std::unique_ptr<RenderContext> context;
    std::unique_ptr<resource::ResourceManager> resources;
    ecs::Registry registry;
    std::unique_ptr<RenderFrame> frame;
    resource::MeshHandle wall, floor, baked;
    std::vector<Entity> pieces;
    glm::mat4 view = cameraAt(glm::vec3(0.0f, 14.0f, 10.0f));

    explicit Base(bool multiDraw = false, bool kernels = false) {
        device.multiDrawSupported = multiDraw;
        device.computeSupported = kernels;
        context = std::make_unique<RenderContext>(device);
        context->init();
        resources = std::make_unique<resource::ResourceManager>();
        resources->init(device);
        frame = std::make_unique<RenderFrame>(device, *context, *resources);
        frame->addPlugin(std::make_unique<MeshPlugin>());
        frame->init(64, 64);
        FrameProfiler::get().setEnabled(true);
        if (kernels) frame->setQualityValue("gpuPlacementInstances", 1.0f);
        wall = makeBox(*resources);
        floor = makeBox(*resources, 30);
        baked = makeBox(*resources, 24, true);
        context->materials().define(5, MaterialRecord{});
        context->materials().define(6, MaterialRecord{});
    }

    Entity spawn(resource::MeshHandle mesh, const glm::vec3& at, u32 material = 0, f32 turn = 0.0f) {
        const Entity e = registry.create();
        ecs::Transform t;
        t.position = t.worldPosition = at;
        t.scale = t.worldScale = glm::vec3(0.4f, 0.3f, 0.5f);
        t.rotation = t.worldRotation = glm::angleAxis(turn, glm::vec3(0.0f, 1.0f, 0.0f));
        registry.emplace<ecs::Transform>(e, t);
        ecs::MeshRenderer r;
        r.mesh = mesh;
        r.opaque = true;
        r.lit = true;
        r.castShadows = true;
        r.material = material;
        r.color = glm::vec4(0.5f + 0.01f * at.x, 0.4f, 0.3f, 1.0f);
        registry.emplace<ecs::MeshRenderer>(e, r);
        pieces.push_back(e);
        return e;
    }

    /** The meshes made of enough triangles that each is asked about before it is drawn. */
    void refine() {
        wall = makeBox(*resources, 1800);
        floor = makeBox(*resources, 1530);
    }

    /** Rows of walls and floors, `side` squared of each, reaching past every edge of the view. */
    void build(i32 side) {
        for (i32 x = 0; x < side; ++x) {
            for (i32 z = 0; z < side; ++z) {
                const f32 px = (static_cast<f32>(x) - static_cast<f32>(side) * 0.5f) * 2.0f;
                const f32 pz = -static_cast<f32>(z) * 2.0f;
                spawn(wall, {px, 1.0f, pz}, 0, 0.1f * static_cast<f32>(x));
                spawn(floor, {px, 0.0f, pz});
            }
        }
    }

    void sun() {
        const Entity e = registry.create();
        ecs::Transform aim;
        aim.rotation = aim.worldRotation = glm::angleAxis(glm::radians(-60.0f), glm::vec3(1.0f, 0.0f, 0.0f));
        registry.emplace<ecs::Transform>(e, aim);
        ecs::Light light;
        light.type = static_cast<i32>(ecs::LightType::Directional);
        light.meshShadows = true;
        registry.emplace<ecs::Light>(e, light);
    }

    /** A wall across the view, which hides what stands behind it. */
    Entity block(const glm::vec3& at) {
        const Entity e = registry.create();
        ecs::Transform t;
        t.position = t.worldPosition = at;
        registry.emplace<ecs::Transform>(e, t);
        ecs::Occluder solid;
        solid.halfExtents = {6.0f, 4.0f, 0.2f};
        registry.emplace<ecs::Occluder>(e, solid);
        return e;
    }

    void move(Entity e, const glm::vec3& at) {
        auto& t = registry.patch<ecs::Transform>(e);
        t.position = t.worldPosition = at;
    }

    /** One frame; what it drew, in no order. */
    std::vector<ReadingDevice::Drawn> draw() {
        device.drawn.clear();
        device.calls = 0;
        device.recordBytes = 0;
        frame->beginFrame();
        frame->begin(view);
        frame->collectAll(registry, true);
        frame->end();
        frame->endFrame();
        std::vector<ReadingDevice::Drawn> out = device.drawn;
        std::sort(out.begin(), out.end());
        return out;
    }
    void settle(int frames = 40) { for (int i = 0; i < frames; ++i) draw(); }
};

using Change = std::function<void(Base&)>;
using Picture = std::vector<ReadingDevice::Drawn>;

/**
 * Whether @p now, drawn a run of pieces at a time, shows what @p then does, drawn piece by piece: every record of it, byte for
 * byte, and nothing more but whole meshes that stand outside the view (@p culled false where a pass looks from elsewhere).
 */
bool shows(const Picture& now, const Picture& then, const glm::mat4& view, bool culled = true) {
    if (then.empty() || !std::includes(now.begin(), now.end(), then.begin(), then.end())) return false;
    if (!culled) return true;
    Picture more;
    std::set_difference(now.begin(), now.end(), then.begin(), then.end(), std::back_inserter(more));
    Frustum frustum;
    frustum.extractFromMatrix(view);
    return std::none_of(more.begin(), more.end(), [&](const ReadingDevice::Drawn& one) {
        glm::vec4 rows[3];
        std::memcpy(rows, one.record.data() + MESH_INSTANCE_TEXEL_MODEL * 16, sizeof(rows));
        const glm::vec3 centre(rows[0].w, rows[1].w, rows[2].w);
        glm::vec3 half;
        for (int i = 0; i < 3; ++i) half[i] = std::abs(rows[i].x) + std::abs(rows[i].y) + std::abs(rows[i].z);
        return frustum.intersectsAABB(centre, half - 1e-3f);
    });
}

/**
 * Draws a base that has settled and then been changed, and one made afresh and changed the same way, whose meshes have all been
 * walked one by one: the two have to show the same, and with @p nothingMore draw the same.
 */
void sameAsWalked(const char* what, const Change& make, const Change& change, bool multiDraw = false, f64 atRest = -1.0,
                  bool nothingMore = false) {
    Base rested(multiDraw), walked(multiDraw);
    make(rested);
    make(walked);
    walked.draw();
    rested.settle();
    const bool laid = counter("render.resting.pieces") > 0.0;
    change(rested);
    change(walked);
    const auto now = rested.draw();
    const f64 left = counter("render.resting.pieces");
    const auto then = walked.draw();
    const bool alone = counter("render.resting.pieces") == 0.0;
    const bool shadows = rested.registry.countOf<ecs::Light>() > 0;
    if (shadows) {
        const LightConstants kept = rested.device.lights(), asked = walked.device.lights();
        f32 off = 0.0f, size = 0.0f;
        for (u32 tile = 0; tile < MAX_SHADOW_TILES; ++tile) {
            for (int c = 0; c < 4; ++c) {
                for (int r = 0; r < 4; ++r) {
                    off = std::max(off, std::abs(kept.shadowMatrix[tile][c][r] - asked.shadowMatrix[tile][c][r]));
                    if (tile == 0 && c != r) size = std::max(size, std::abs(asked.shadowMatrix[tile][c][r]));
                }
            }
        }
        CHECK(size > 0.0f && off < 1e-5f, (std::string("the maps reach as far: ") + what).c_str());
    }
    const bool same = nothingMore ? now == then : shows(now, then, rested.view, !shadows) && shows(then, then, rested.view);
    if (!laid || !alone || !same || rested.device.misread || walked.device.misread || (atRest >= 0.0 && left != atRest)) {
        std::printf("      laid %d, alone %d, %zu drawn against %zu, at rest %g of %g\n", laid, alone, now.size(), then.size(), left, atRest);
    }
    CHECK(laid && alone && same && !rested.device.misread && !walked.device.misread
              && (atRest < 0.0 || left == atRest), what);
}

void testTable() {
    ReadingDevice device;
    ResidentRecords table(device);
    std::vector<u8> bytes(20 * MESH_INSTANCE_STRIDE, 7);
    auto first = table.take(bytes.data(), static_cast<u32>(bytes.size()));
    CHECK(first && first->first == 0, "a span is taken from the start of an empty table");
    const u32 half = MESH_INSTANCE_STRIDE / 2;
    auto second = table.take(bytes.data(), half);
    CHECK(second && second->first == 32 && second->serial != first->serial, "spans are whole grains, each named for its own bytes");
    CHECK(table.record(32)[half - 1] == 7 && table.record(32)[half] == 0, "the part of a record not given is zero");
    table.upload();
    const TextureHandle made = table.texture();
    CHECK(made != TextureHandle::Invalid && device.createTextureCalls == 1, "the texture is made with what was taken");
    const int updates = device.updateTextureCalls;
    table.upload();
    CHECK(device.updateTextureCalls == updates && device.createTextureCalls == 1, "with nothing taken since, nothing is written");

    first.reset();
    auto third = table.take(bytes.data(), MESH_INSTANCE_STRIDE);
    CHECK(third->first == 48, "a span let go is not taken again in the same frame");
    table.beginFrame();
    auto fourth = table.take(bytes.data(), MESH_INSTANCE_STRIDE);
    CHECK(fourth->first == 0, "but is in the next");
    const auto copy = fourth;
    fourth.reset();
    table.beginFrame();
    CHECK(table.take(bytes.data(), MESH_INSTANCE_STRIDE)->first != 0, "a span is held for as long as anyone holds its lease");
    device.recordBytes = 0;
    table.upload();
    CHECK(device.recordBytes > 0 && device.recordBytes <= 80 * MESH_INSTANCE_STRIDE, "only what was taken is written");

    std::vector<u8> large(5000 * MESH_INSTANCE_STRIDE, 9);
    auto big = table.take(large.data(), static_cast<u32>(large.size()));
    table.upload();
    CHECK(big && table.texture() != made && table.record(0)[0] == 7 && table.record(big->first + 4999)[0] == 9,
          "the table grows, with what it held where it was");

    device.markDeviceLost(GfxDeviceLostReason::Unknown);
    table.upload();
    device.recordBytes = 0;
    CHECK(device.recoverDevice(), "the device comes back");
    table.upload();
    CHECK(device.recordBytes >= 5000 * MESH_INSTANCE_STRIDE, "and is given everything the table holds");
    CHECK(!table.reserve(MESH_INSTANCE_MAX_RECORDS), "a table that cannot grow any more says so");
    CHECK(table.take(bytes.data(), MESH_INSTANCE_STRIDE, MESH_INSTANCE_MAX_RECORDS) == nullptr,
          "and one asked to leave more than it has gives nothing");

    ResidentRecords::Lease outlives;
    {
        ResidentRecords brief(device);
        outlives = brief.take(bytes.data(), MESH_INSTANCE_STRIDE);
        CHECK(brief.holds(outlives), "a table knows its own spans");
        brief.shutdown();
        CHECK(!brief.holds(outlives), "and not the ones from before it was shut down");
    }
    outlives.reset();
}

void testBlocks() {
    ReadingDevice device;
    ResidentRecords table(device);
    RestingPieces resting;
    std::vector<Entity> refused;
    const u32 set = resting.makeSet();
    std::mt19937 random(7);
    std::uniform_real_distribution<f32> at(-200.0f, 200.0f);
    const auto piece = [&](u32 id, const glm::vec3& centre) {
        RestingPiece p;
        p.entity = Entity::make(id, 1);
        p.centre = centre;
        p.half = glm::vec3(1.0f, 2.0f, 0.5f);
        p.sphere = glm::vec4(centre, 2.3f);
        p.grow = 1.0f;
        std::memcpy(p.record.data(), &id, 4);
        return p;
    };
    constexpr u32 kPieces = 3000;
    for (u32 id = 0; id < kPieces; ++id) resting.add(set, piece(id, {at(random), at(random) * 0.05f, at(random)}));
    const u32 laid = resting.lay(table, 0, refused);
    CHECK(laid == resting.blockCount() && resting.pieceCount() == kPieces, "every block is laid once, whatever was added to it");
    CHECK(resting.blockCount() >= kPieces / RestingPieces::BLOCK && resting.blockCount() <= kPieces / 60, "in blocks more than half full");

    const auto sound = [&] {
        u32 walk = 0, seen = 0;
        while (const RestingPieces::Block* block = resting.next(walk)) {
            if (block->pieces.size() > RestingPieces::BLOCK || block->pieces.size() != block->entities.size() || !block->span) return ~0u;
            for (usize i = 0; i < block->pieces.size(); ++i) {
                const RestingPiece& p = block->pieces[i];
                const RestingPieces::Run& run = block->runs[i / RestingPieces::RUN];
                u32 id = 0;
                std::memcpy(&id, table.record(block->span->first + static_cast<u32>(i)), 4);
                const bool inRun = glm::all(glm::lessThanEqual(glm::abs(p.centre - run.centre) + p.half, run.half + 1e-3f));
                const bool inBlock = glm::all(glm::lessThanEqual(glm::abs(p.centre - block->centre) + p.half, block->half + 1e-3f));
                const bool inSphere = glm::length(glm::vec3(p.sphere) - glm::vec3(run.sphere)) + p.sphere.w <= run.sphere.w + 1e-3f;
                if (id != p.entity.index() || block->entities[i] != p.entity || !inRun || !inBlock || !inSphere) return ~0u;
                ++seen;
            }
        }
        return seen;
    };
    CHECK(sound() == kPieces, "each piece's record is where its block says, inside its run's box and sphere");

    CHECK(resting.remove(Entity::make(17, 1)) && !resting.remove(Entity::make(17, 1)), "a piece is taken out once");
    CHECK(!resting.remove(Entity::make(18, 2)), "and not by the name of another that had its index");
    CHECK(resting.lay(table, 0, refused) == 1 && sound() == kPieces - 1, "which lays the one block it was in");
    CHECK(resting.lay(table, 0, refused) == 0, "and a frame without a change lays none");

    for (u32 id = 0; id < kPieces; ++id) {
        if (id % 16 != 0) resting.remove(Entity::make(id, 1));
    }
    resting.lay(table, 0, refused);
    const u32 left = resting.pieceCount();
    CHECK(sound() == left && resting.blockCount() <= left / 20, "blocks left nearly empty are joined");
    for (u32 id = 0; id < kPieces; ++id) resting.remove(Entity::make(id, 1));
    CHECK(resting.pieceCount() == 0 && resting.blockCount() == 0 && resting.anyOf(set) == INVALID_ENTITY, "an emptied set holds no block");
    resting.add(set, piece(1, glm::vec3(0.0f)));
    resting.lay(table, 0, refused);
    CHECK(sound() == 1 && resting.anyOf(set) == Entity::make(1, 1), "and may be filled again");

    const u32 heap = resting.makeSet();
    for (u32 id = 100; id < 100 + 300; ++id) resting.add(heap, piece(id, glm::vec3(4.0f)));
    resting.add(heap, piece(900, glm::vec3(5.0f)));
    resting.lay(table, 0, refused);
    CHECK(resting.setSize(heap) == 301, "pieces that all stand on one point are one block, however many");
    resting.dropSet(heap);
    CHECK(resting.pieceCount() == 1 && resting.blockOf(Entity::make(150, 1)) == RestingPieces::NONE, "a dropped set forgets its pieces");

    resting.add(set, piece(2, glm::vec3(3.0f)));
    CHECK(resting.lay(table, MESH_INSTANCE_MAX_RECORDS, refused) == 0 && refused.size() == 2 && resting.pieceCount() == 0,
          "pieces there is no room for are handed back");
}

void testSameAsWalked() {
    const Change base = [](Base& b) { b.build(24); };
    const Change nothing = [](Base&) {};
    for (const bool multi : {false, true}) {
        sameAsWalked(multi ? "a settled base draws what it did (runs in one call)" : "a settled base draws what it did", base, nothing, multi, 1152);
        sameAsWalked(multi ? "with shadows (runs in one call)" : "with shadows", [&](Base& b) { b.sun(); base(b); }, nothing, multi, 1152);
    }
    sameAsWalked("from another place", base, [](Base& b) { b.view = cameraAt(glm::vec3(9.0f, 6.0f, -12.0f)); }, false, 1152);
    sameAsWalked("from close by, where most of it is out of view", base,
                 [](Base& b) { b.view = cameraAt(glm::vec3(3.0f, 1.0f, -30.0f)); }, false, 1152);
    const Change refined = [&](Base& b) { b.refine(); base(b); };
    for (const bool multi : {false, true}) {
        sameAsWalked(multi ? "and no more than it did, of dear ones (runs in one call)" : "and no more than it did, of dear ones", refined,
                     [](Base& b) { b.view = cameraAt(glm::vec3(3.0f, 1.0f, -30.0f)); }, multi, 1152, true);
    }
    const Change few = [](Base& b) {
        for (i32 i = 0; i < 12; ++i) {
            b.spawn(b.wall, {(static_cast<f32>(i % 4) - 1.5f) * 14.0f, 1.0f, static_cast<f32>(i / 4) * -14.0f});
        }
    };
    sameAsWalked("nor of a few that stand far apart", few, [](Base& b) { b.view = cameraAt(glm::vec3(3.0f, 1.0f, -10.0f)); }, false, 12, true);
    sameAsWalked("nor any more shadows", [&](Base& b) { b.sun(); refined(b); }, nothing, false, 1152, true);
    sameAsWalked("a piece that moved", [&](Base& b) { b.sun(); base(b); },
                 [](Base& b) { b.move(b.pieces[40], {0.0f, 3.0f, -6.0f}); }, false, 1151);
    sameAsWalked("a tinted piece", base,
                 [](Base& b) { b.registry.patch<ecs::MeshRenderer>(b.pieces[41]).color = glm::vec4(1.0f, 0.0f, 0.0f, 1.0f); }, false, 1151);
    sameAsWalked("a piece given another mesh", base,
                 [](Base& b) { b.registry.patch<ecs::MeshRenderer>(b.pieces[42]).mesh = b.floor; }, false, 1151);
    sameAsWalked("a piece switched off", base,
                 [](Base& b) { b.registry.patch<ecs::MeshRenderer>(b.pieces[43]).enabled = false; }, false, 1151);
    sameAsWalked("a piece destroyed", [&](Base& b) { b.sun(); base(b); }, [](Base& b) { b.registry.destroy(b.pieces[44]); }, false, 1151);
    sameAsWalked("a mesh taken off its entity", base, [](Base& b) { b.registry.remove<ecs::MeshRenderer>(b.pieces[45]); }, false, 1151);
    sameAsWalked("a piece added", base, [](Base& b) { b.spawn(b.wall, {1.0f, 2.0f, -4.0f}); }, false, 1152);
    sameAsWalked("a piece given copies of itself", base, [](Base& b) {
        auto& set = b.registry.emplace<ecs::MeshInstances>(b.pieces[46]);
        set.transforms = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 1, 1, 1, 1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0, 1, 1, 1, 1};
        set.originMin = glm::vec3(0.0f);
        set.originMax = glm::vec3(2.0f, 0.0f, 0.0f);
        set.maxScale = 1.0f;
    }, false, 1151);
    sameAsWalked("a piece in a sorting group", base,
                 [](Base& b) { b.registry.emplace<ecs::SortingGroup>(b.pieces[47]); }, false, 1151);
    sameAsWalked("a transform written again as it was", base,
                 [](Base& b) { for (const Entity e : b.pieces) b.registry.patch<ecs::Transform>(e); }, false, 1152);
    sameAsWalked("a new origin", [&](Base& b) { b.sun(); base(b); }, [](Base& b) {
        setRenderOrigin(glm::dvec3(5.0, 0.0, -3.0));
        b.view = b.view * glm::translate(glm::mat4(1.0f), glm::vec3(5.0f, 0.0f, -3.0f));
    }, false, 1152);
    setRenderOrigin(glm::dvec3(0.0));
}

void testMaterials() {
    const Change base = [](Base& b) {
        b.build(12);
        for (i32 i = 0; i < 40; ++i) b.spawn(b.wall, {static_cast<f32>(i % 8) * 1.5f - 6.0f, 2.0f, -static_cast<f32>(i / 8) * 1.5f}, 5);
    };
    sameAsWalked("a material changed under its pieces", base, [](Base& b) {
        MaterialRecord changed;
        changed.depthBias = 3;
        b.context->materials().define(5, changed);
    }, false, 328);
    sameAsWalked("a piece given another material", base,
                 [](Base& b) { b.registry.patch<ecs::MeshRenderer>(b.pieces[300]).material = 6; }, false, 327);
}

void testLight() {
    const glm::vec3 lo(-9.0f, -1.0f, -14.0f), hi(3.0f, 4.0f, 2.0f);
    ProbeVolume volume;
    volume.resolution = {2, 1, 2};
    for (i32 i = 0; i < 4 * 9; ++i) volume.irradiance.push_back(glm::vec3(0.1f * static_cast<f32>(i)));
    const Change base = [&](Base& b) {
        b.build(16);
        b.context->probes().add(lo, hi, &volume);
        b.context->reflections().add(lo * 0.5f, hi, 1, 2);
    };
    const Change nothing = [](Base&) {};
    for (const bool multi : {false, true}) {
        sameAsWalked(multi ? "the light each piece stands in (runs in one call)" : "the light each piece stands in", base, nothing, multi, 512);
    }
    sameAsWalked("and of dear ones part of which is in view", [&](Base& b) { b.refine(); base(b); },
                 [](Base& b) { b.view = cameraAt(glm::vec3(3.0f, 1.0f, -14.0f)); }, false, 512, true);
    sameAsWalked("light that went out", base, [](Base& b) { b.context->probes().clear(); }, false, 512);
    sameAsWalked("a reflection that moved", base, [&](Base& b) {
        b.context->reflections().clear();
        b.context->reflections().add(lo * 0.2f, hi * 2.0f, 2, 3);
    }, false, 512);

    const Change lightmapped = [&](Base& b) {
        b.build(8);
        const std::vector<u8> texels(4 * 4 * 4, 255);
        const auto atlas = b.resources->createTexture(resource::ResourceContent::Transient, 4, 4, texels, TextureFormat::RGBA8);
        const auto other = b.resources->createTexture(resource::ResourceContent::Transient, 4, 4, texels, TextureFormat::RGBA8);
        for (i32 i = 0; i < 60; ++i) {
            const Entity e = b.spawn(b.baked, {static_cast<f32>(i % 10) - 5.0f, 2.0f, -static_cast<f32>(i / 10) * 2.0f});
            if (i % 3 == 0) continue;
            auto& baked = b.registry.emplace<ecs::MeshLightmap>(e);
            baked.lightmap = i % 3 == 1 ? atlas : other;
            baked.scaleOffset = glm::vec4(0.1f, 0.1f, 0.01f * static_cast<f32>(i), 0.0f);
        }
    };
    sameAsWalked("each piece's patch of the lightmap", lightmapped, nothing, false, 188);
    sameAsWalked("a patch that moved", lightmapped,
                 [](Base& b) { b.registry.patch<ecs::MeshLightmap>(b.pieces[129]).scaleOffset.w = 0.5f; }, false, 187);
    sameAsWalked("a lightmap taken off", lightmapped, [](Base& b) { b.registry.remove<ecs::MeshLightmap>(b.pieces[129]); }, false, 187);
}

/** A base at rest whose pieces a kernel chooses, against one drawn piece by piece. */
void testChosenByKernel() {
    const auto sees = [](const char* what, const Change& make, const Change& change, u32 framesAfter = 0) {
        Base rested(false, true), walked;
        make(rested);
        make(walked);
        walked.draw();
        rested.settle();
        change(rested);
        change(walked);
        for (u32 i = 0; i < framesAfter; ++i) rested.draw();
        const auto now = rested.draw();
        const bool shadows = rested.registry.countOf<ecs::Light>() > 0;
        const f64 chosen = counter(shadows ? "render.shadow.gpuSeen" : "render.placements.gpuSeen"), atRest = counter("render.resting.pieces");
        const u32 dispatched = static_cast<u32>(rested.device.dispatchComputeCalls);
        // Nothing has changed, so nothing is chosen again, and what was chosen is still what is drawn.
        const auto again = rested.draw();
        const bool stands = static_cast<u32>(rested.device.dispatchComputeCalls) == dispatched;
        const auto then = walked.draw();
        const bool same = shadows ? shows(now, then, rested.view, false) : now == then && again == now;
        if (!same || !stands || chosen <= 0.0 || rested.device.misread) {
            std::printf("      %zu drawn against %zu, %g chosen among of %g at rest, stands %d, misread %d\n", now.size(), then.size(), chosen,
                        atRest, stands, rested.device.misread);
        }
        CHECK(same && stands && chosen > 0.0 && !rested.device.misread, (std::string("a kernel chooses ") + what).c_str());
    };
    const Change nothing = [](Base&) {};
    const Change base = [](Base& b) { b.build(24); };
    sees("the pieces in view and no others", base, nothing);
    sees("for a view that turned", base, [](Base& b) { b.view = cameraAt(glm::vec3(12.0f, 9.0f, -14.0f)); });
    sees("the pieces a wall does not hide", base, [](Base& b) { b.block({0.0f, 4.0f, -6.0f}); });
    sees("the pieces a wall that moved does not hide", [](Base& b) { b.build(24); b.block({0.0f, 4.0f, -6.0f}); },
         [](Base& b) { b.registry.each<ecs::Occluder>([&](Entity e, ecs::Occluder&) { b.move(e, {3.0f, 4.0f, -9.0f}); }); });
    sees("among what a moved piece left", base, [](Base& b) { b.move(b.pieces[700], {0.0f, 2.5f, -8.0f}); });
    sees("a moved piece again once it rests", base, [](Base& b) { b.move(b.pieces[700], {0.0f, 2.5f, -8.0f}); }, 40);
    sees("among what is left of others taken away", base, [](Base& b) {
        for (usize i = 0; i < 300; ++i) b.registry.destroy(b.pieces[i * 3]);
    }, 3);
    // More than the table and the bounds beside it had room for, laid over frames a kernel chose from the smaller ones in.
    sees("from a table that grew", [](Base& b) { b.build(8); }, [](Base& b) {
        b.build(24);
        for (int i = 0; i < 1000; ++i) b.spawn(b.wall, {0.7f * static_cast<f32>(i % 40) - 14.0f, 3.0f, -1.0f * static_cast<f32>(i / 40)});
        for (int i = 0; i < 3000; ++i) b.spawn(b.floor, {0.5f * static_cast<f32>(i % 60) - 15.0f, 6.0f, -0.7f * static_cast<f32>(i / 60)});
    }, 60);
    // The frame after the turn counts what there is to choose among, the next leaves the choice, and past it the maps stand undrawn.
    sees("a sun's casters", [](Base& b) { b.sun(); b.build(24); },
         [](Base& b) { b.view = cameraAt(glm::vec3(12.0f, 9.0f, -14.0f)); }, 1);
}

void testCost() {
    Base base(true);
    base.sun();
    base.build(32);
    base.draw();
    const u32 whole = static_cast<u32>(counter("render.mesh.walked"));
    base.settle();
    CHECK(counter("render.resting.pieces") == 2048.0, "a base left alone comes to rest whole");
    base.draw();
    CHECK(base.device.recordBytes == 0, "a frame of it at rest writes no record");
    CHECK(counter("render.mesh.walked") * 20 < whole, "and visits its blocks and not its pieces");
    CHECK(counter("render.shadow.boundsAsked") == 0.0, "nor asks them where the shadows reach");
    CHECK(counter("render.resting.laid") == 0.0, "and lays none");

    base.move(base.pieces[700], {0.0f, 4.0f, -8.0f});
    base.draw();
    CHECK(counter("render.resting.laid") == 1.0, "one piece that moves lays its own block again");
    CHECK(counter("render.resident.rows") <= 2.0 && base.device.recordBytes <= 4 * MESH_INSTANCE_TEXTURE_WIDTH * 16,
          "and that block, the piece and the entries are what is written");
    base.draw();
    base.draw();
    CHECK(counter("render.resting.pieces") == 2047.0, "it is drawn on its own");
    CHECK(counter("render.shadow.boundsAsked") == 1.0, "and is the one asked where it stands");
    base.settle(30);
    CHECK(counter("render.resting.pieces") == 2048.0, "until it has stood still for a while");

    u32 rests = 0;
    for (int i = 0; i < 300; ++i) {
        base.move(base.pieces[700], {0.0f, 4.0f, -8.0f + 0.01f * static_cast<f32>(i / 12)});
        base.draw();
        rests += counter("render.resting.laid") > 0.0;
    }
    CHECK(rests < 24, "one that keeps stopping and going is left alone for longer each time");

    base.registry.setChangeAudit(true);
    base.settle(3);
    CHECK(counter("render.mesh.proxy.stale") == 0.0, "what is laid is what the components derive");
    CHECK(counter("render.shadow.heldStale") == 0.0, "and the shadows held from before are the ones it casts");
    const f64 atRest = counter("render.resting.pieces");
    base.registry.get<ecs::MeshRenderer>(base.pieces[9]).color.r = 0.9f;
    base.draw();
    CHECK(counter("render.mesh.proxy.stale") > 0.0, "a write that nothing stamped is found");
    CHECK(counter("render.resting.pieces") == atRest - 1.0, "and its piece drawn as it is now");
    base.registry.setChangeAudit(false);
}

void testLostDevice() {
    Base base;
    base.build(16);
    base.settle();
    const auto before = base.draw();

    base.device.markDeviceLost(GfxDeviceLostReason::Unknown);
    base.draw();
    CHECK(base.device.recoverDevice(), "the device comes back under a base at rest");
    const auto after = base.draw();
    CHECK(!after.empty() && after == before && !base.device.misread, "which is drawn as it was");
}

void testTwoWorlds() {
    Base base;
    base.build(12);
    base.settle();
    CHECK(counter("render.resting.pieces") == 288.0, "a base rests");
    base.frame->shutdown();
    base.frame = std::make_unique<RenderFrame>(base.device, *base.context, *base.resources);
    base.frame->addPlugin(std::make_unique<MeshPlugin>());
    base.frame->init(64, 64);
    const auto walked = base.draw();
    base.settle();
    CHECK(counter("render.resting.pieces") == 288.0 && shows(base.draw(), walked, base.view) && !base.device.misread,
          "and again under a frame made after the first was shut down");
}

}  // namespace

int main() {
    testTable();
    testBlocks();
    testSameAsWalked();
    testMaterials();
    testLight();
    testChosenByKernel();
    testCost();
    testLostDevice();
    testTwoWorlds();
    if (g_failures == 0) std::printf("\nall checks passed\n");
    else std::printf("\n%d check(s) FAILED\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
