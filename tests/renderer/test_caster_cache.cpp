#include "MockGfxDevice.hpp"
#include "esengine/renderer/frame/FrameConstants.hpp"
#include "esengine/renderer/frame/RenderFrame.hpp"
#include "esengine/renderer/frame/RenderContext.hpp"
#include "esengine/renderer/frame/PostProcessPipeline.hpp"
#include "esengine/renderer/plugins/MeshPlugin.hpp"
#include "esengine/renderer/draw/MeshGeometry.hpp"
#include "esengine/renderer/store/MaterialStore.hpp"
#include "esengine/resource/ResourceManager.hpp"
#include "esengine/resource/ShaderParser.hpp"
#include "esengine/ecs/Registry.hpp"
#include "esengine/ecs/components/Transform.hpp"
#include "esengine/ecs/components/MeshRenderer.hpp"
#include "esengine/ecs/components/Light.hpp"
#include "esengine/core/FrameProfiler.hpp"

#include <glm/gtc/matrix_transform.hpp>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <memory>
#include <set>
#include <utility>
#include <vector>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

namespace {

constexpr u32 kW = 64;
constexpr u32 kH = 64;

struct Vertex { f32 x, y, z, nx, ny, nz; };

resource::MeshHandle makeBox(resource::ResourceManager& resources, bool normals = false, u32 indexCount = 36) {
    const Vertex verts[8] = {
        {-1, -1, -1, 0, 1, 0}, {1, -1, -1, 0, 1, 0}, {1, 1, -1, 0, 1, 0}, {-1, 1, -1, 0, 1, 0},
        {-1, -1, 1, 0, 1, 0},  {1, -1, 1, 0, 1, 0},  {1, 1, 1, 0, 1, 0},  {-1, 1, 1, 0, 1, 0},
    };
    const u32 indices[36] = {0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
                             3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2};
    const GfxVertexAttribute channels[2] = {
        {0, 3, GfxDataType::Float, false, 0, 0},
        {static_cast<u32>(normals ? MeshChannel::Normal : MeshChannel::TexCoord0), 3, GfxDataType::Float, false, 12, 0},
    };
    return resources.createMesh(ConstSpan<u8>(reinterpret_cast<const u8*>(verts), sizeof(verts)), ConstSpan<u32>(indices, indexCount),
                                ConstSpan<GfxVertexAttribute>(channels, 2), sizeof(Vertex), glm::vec3(-1.0f), glm::vec3(1.0f),
                                MeshRecovery::HostOnly);
}

Entity spawnMesh(ecs::Registry& registry, resource::MeshHandle mesh, const glm::vec3& at, const glm::vec3& scale) {
    const Entity e = registry.create();
    ecs::Transform t;
    t.position = t.worldPosition = at;
    t.scale = t.worldScale = scale;
    registry.emplace<ecs::Transform>(e, t);
    ecs::MeshRenderer r;
    r.mesh = mesh;
    r.opaque = true;
    r.lit = true;
    r.castShadows = true;
    registry.emplace<ecs::MeshRenderer>(e, r);
    return e;
}

void moveTo(ecs::Registry& registry, Entity e, const glm::vec3& at) {
    auto& t = registry.patch<ecs::Transform>(e);
    t.position = t.worldPosition = at;
}

void place(ecs::Registry& registry, Entity e, const std::vector<glm::vec3>& spots) {
    auto& set = registry.patch<ecs::MeshInstances>(e);
    set.transforms.assign(spots.size() * 16, 0.0f);
    glm::vec3 lo = spots.front(), hi = spots.front();
    for (usize i = 0; i < spots.size(); ++i) {
        f32* r = set.transforms.data() + i * 16;
        r[0] = r[5] = r[10] = 1.0f;
        r[3] = spots[i].x;
        r[7] = spots[i].y;
        r[11] = spots[i].z;
        r[12] = r[13] = r[14] = r[15] = 1.0f;
        lo = glm::min(lo, spots[i]);
        hi = glm::max(hi, spots[i]);
    }
    set.originMin = lo;
    set.originMax = hi;
    set.maxScale = 1.0f;
}

glm::mat4 cameraAt(const glm::vec3& eye) {
    const glm::mat4 proj = glm::perspective(glm::radians(60.0f), 1.0f, 0.5f, 200.0f);
    return proj * glm::lookAt(eye, eye + glm::vec3(0.0f, -0.6f, -1.0f), glm::vec3(0.0f, 1.0f, 0.0f));
}

f64 counter(const char* name) {
    const std::string json = FrameProfiler::get().lastCountersJson();
    const std::string key = std::string("\"") + name + "\":";
    const usize at = json.find(key);
    return at == std::string::npos ? -1.0 : std::atof(json.c_str() + at + key.size());
}

void drawFrame(RenderFrame& frame, ecs::Registry& registry, const glm::mat4& vp) {
    frame.beginFrame();
    frame.begin(vp);
    frame.collectAll(registry, true);
    frame.end();
    frame.endFrame();
}

void testPostProcessParamReuse(MockGfxDevice& device, RenderContext& context,
                               resource::ResourceManager& resources, RenderFrame& frame,
                               ecs::Registry& registry) {
    auto* post = frame.postProcess();
    CHECK(post != nullptr, "the frame has a post-processing pipeline");
    if (!post) return;
    const auto shader = resources.createShader("vertex", "fragment", false);
    MaterialUniformLayout layout;
    layout.blockSize = 16;
    MaterialParamSlot gain;
    gain.name = "u_testGain";
    layout.params.push_back(gain);
    context.materials().registerLayout(shader, layout);
    const auto drawPasses = [&](f32 first, f32 second) {
        post->clearPasses();
        post->addPass("first", shader);
        post->addPass("second", shader);
        post->setPassUniformFloat("first", gain.name, first);
        post->setPassUniformFloat("second", gain.name, second);
        drawFrame(frame, registry, glm::mat4(1.0f));
    };

    drawPasses(71.0f, 83.0f);
    const auto firstUbo = post->getPass("first")->paramUbo;
    const auto secondUbo = post->getPass("second")->paramUbo;
    CHECK(firstUbo != BufferHandle::Invalid && secondUbo != BufferHandle::Invalid && firstUbo != secondUbo,
          "two active passes keep independent parameter storage");

    int paramUploads = 0;
    device.observeUpdateBuffer = [&](const void* data, u32 size) {
        if (size != layout.blockSize) return;
        f32 value;
        std::memcpy(&value, data, sizeof(value));
        if (value == 71.0f || value == 83.0f || value == 97.0f) ++paramUploads;
    };
    drawPasses(83.0f, 71.0f);
    CHECK(post->getPass("first")->paramUbo == secondUbo && post->getPass("second")->paramUbo == firstUbo,
          "a rebuilt chain picks matching parameter bytes even when pass order changes");
    CHECK(paramUploads == 0, "matching pass contents are bound without uploading again");

    drawPasses(83.0f, 97.0f);
    const f32 expected[4] = {97.0f, 0.0f, 0.0f, 0.0f};
    CHECK(paramUploads == 1 && device.retainedUniformEquals(post->getPass("second")->paramUbo, expected, sizeof(expected)),
          "a changed pass uploads exactly the new block");
    device.observeUpdateBuffer = {};
    post->clearPasses();
}

void testDistantOrthoFrame() {
    MockGfxDevice device;
    RenderContext context(device);
    context.init();
    const auto projection = glm::orthoRH_NO(-48.0f, 48.0f, -48.0f, 48.0f, -1000.0f, 1000.0f);
    for (const auto range : {ClipDepthRange::MinusOneToOne, ClipDepthRange::ZeroToOne}) {
        device.clipRange = range;
        for (float x : {536870976.0f, -536871040.0f}) {
            const auto view = glm::translate(projection, glm::vec3(-x, 0, 0));
            int writes = 0;
            device.observeUpdateBuffer = [&](const void* data, u32 size) {
                if (size != sizeof(FrameConstants)) return;
                FrameConstants frame;
                std::memcpy(&frame, data, size);
                const glm::vec4 centre = frame.inverseViewProjection * glm::vec4(0, 0, range == ClipDepthRange::ZeroToOne ? 0.5f : 0.0f, 1);
                CHECK(centre.x / centre.w == x, "orthographic inverse keeps the distant centre on the lamp");
                ++writes;
            };
            context.updateCameraConstants(view);
            context.prepareFrameConstants(context.frameUbo(), toClipDepthRange(view, range));
            device.observeUpdateBuffer = {};
            CHECK(writes == 2, "camera and staged view both upload their inverse");
        }
    }
}

void testRigidMeshRecords() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    ecs::Registry registry;
    const glm::vec3 at{3.0f, 5.0f, -20.0f}, scale{-2.0f, 0.5f, 4.0f};
    const auto entity = spawnMesh(registry, makeBox(resources, true), at, scale);
    const auto rotation = glm::angleAxis(0.7f, glm::normalize(glm::vec3(1, 2, 3)));
    auto& transform = registry.patch<ecs::Transform>(entity);
    transform.rotation = transform.worldRotation = rotation;
    const glm::vec4 tint{0.2f, 0.3f, 0.4f, 0.6f};
    registry.patch<ecs::MeshRenderer>(entity).color = tint;
    TransientBufferPool pool(device);
    pool.init();
    DrawList list;
    const ClipState clips;
    Frustum frustum;
    const auto vp = glm::ortho(-50.0f, 50.0f, -50.0f, 50.0f, 0.0f, 100.0f);
    frustum.extractFromMatrix(vp);
    RenderFrameContext ctx{context, resources};
    ctx.view_projection = vp;
    RenderCollectContext collect{registry, frustum, clips, pool, list, ctx, computeCameraView(vp)};
    MeshPlugin plugin;
    plugin.init(ctx);
    const auto check = [&](bool normals, glm::vec3 position) {
        pool.beginFrame();
        list.clear();
        plugin.collect(collect);
        CHECK(list.commandCount() == 1, "one rigid draw");
        if (list.commandCount() != 1) return;
        const auto model = glm::translate(glm::mat4(1), position) * glm::mat4_cast(rotation) * glm::scale(glm::mat4(1), scale);
        const auto nrm = glm::transpose(glm::inverse(glm::mat3(model)));
        glm::vec4 expected[MESH_INSTANCE_TEXELS]{};
        for (u32 i = 0; i < 3; ++i) {
            expected[MESH_INSTANCE_TEXEL_MODEL + i] = glm::transpose(model)[i];
            expected[MESH_INSTANCE_TEXEL_NORMAL + i] = normals ? glm::vec4(nrm[i], 0.0f) : glm::vec4(0.0f);
        }
        expected[MESH_INSTANCE_TEXEL_TINT] = tint;
        expected[MESH_INSTANCE_TEXEL_LIGHTMAP] = glm::vec4(0.0f);
        const auto offset = list.command(0).vertex_byte_offset;
        auto* data = pool.meshRecordData(offset, MESH_INSTANCE_STRIDE);
        CHECK(std::memcmp(data, expected, MESH_INSTANCE_STRIDE) == 0, "model rows, tint, normal padding and empty lightmap match");
        std::memset(data, 0xab, MESH_INSTANCE_STRIDE);
    };
    check(true, at);
    check(true, at);
    const glm::vec3 moved{-8.0f, 7.0f, -15.0f};
    moveTo(registry, entity, moved);
    check(true, moved);
    registry.patch<ecs::MeshRenderer>(entity).mesh = makeBox(resources, false);
    check(false, moved);
    check(false, moved);
}

void testMeshProbeActivation() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    ecs::Registry registry;
    const auto mesh = makeBox(resources, true);
    spawnMesh(registry, mesh, {0.0f, 0.0f, -20.0f}, glm::vec3(1.0f));

    TransientBufferPool pool(device);
    pool.init();
    DrawList list;
    const ClipState clips;
    Frustum frustum;
    const auto projection = glm::ortho(-50.0f, 50.0f, -50.0f, 50.0f, 0.0f, 100.0f);
    frustum.extractFromMatrix(projection);
    RenderFrameContext frameContext{context, resources};
    frameContext.view_projection = projection;
    RenderCollectContext collect{registry, frustum, clips, pool, list, frameContext, {}};
    MeshPlugin plugin;
    plugin.init(frameContext);
    const auto probeIndex = [&] {
        pool.beginFrame();
        list.clear();
        plugin.collect(collect);
        CHECK(list.commandCount() == 1, "the mesh remains visible as the scene's probes change");
        return list.commandCount() == 1 ? list.command(0).probe_index : 0u;
    };

    CHECK(probeIndex() == 0, "an empty scene needs no per-mesh probe record");
    const glm::vec3 lo{-2.0f, -2.0f, -22.0f}, hi{2.0f, 2.0f, -18.0f};
    CHECK(context.reflections().add(lo, hi, 1, 2), "register the reflection probe");
    CHECK(probeIndex() != 0, "a reflection alone needs a per-mesh probe record");
    context.reflections().clear();
    CHECK(probeIndex() == 0, "removing the reflection probe clears the draw's probe record");

    ProbeVolume volume;
    volume.resolution = {1, 1, 1};
    volume.irradiance.assign(9, glm::vec3(1.0f));
    context.probes().add(lo, hi, &volume);
    CHECK(probeIndex() != 0 && context.probes().perObjectDraws() == 1,
          "an irradiance volume alone still supplies and counts per-object lighting");
    context.probes().clear();
    CHECK(probeIndex() == 0, "removing the irradiance volume clears the draw's probe record");
}

void testCausticReceiverLists() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    ecs::Registry registry;
    spawnMesh(registry, makeBox(resources), {-4.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    const auto mover = spawnMesh(registry, makeBox(resources, false, 12), {4.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    registry.patch<ecs::MeshRenderer>(mover).castShadows = false;
    const auto glass = spawnMesh(registry, makeBox(resources), {0.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    registry.patch<ecs::MeshRenderer>(glass).opaque = false;

    RenderFrameContext frameContext{context, resources};
    frameContext.view_projection = glm::ortho(-50.0f, 50.0f, -50.0f, 50.0f, 0.0f, 100.0f);
    frameContext.purpose = RenderPurpose::ShadowDepth;
    frameContext.causticReceivers = true;
    MeshPlugin plugin;
    plugin.init(frameContext);
    u64 key = 0;
    plugin.castInputs(frameContext, registry, key);
    moveTo(registry, mover, {5.0f, 0.0f, -20.0f});
    plugin.castInputs(frameContext, registry, key);
    moveTo(registry, mover, {6.0f, 0.0f, -20.0f});
    plugin.castInputs(frameContext, registry, key);
    CHECK(plugin.castMoverCount() == 1, "the displaced receiver is tracked as moving");

    TransientBufferPool fixedPool(device), movingPool(device);
    fixedPool.init();
    movingPool.init();
    fixedPool.beginFrame();
    movingPool.beginFrame();
    DrawList fixed, moving;
    const ClipState clips;
    Frustum frustum;
    frustum.extractFromMatrix(frameContext.view_projection);
    RenderCollectContext fixedCollect{registry, frustum, clips, fixedPool, fixed, frameContext, {}};
    RenderCollectContext movingCollect{registry, frustum, clips, movingPool, moving, frameContext, {}};
    fixedCollect.casters = CasterSplit::Held;
    movingCollect.casters = CasterSplit::Movers;
    auto& profiler = FrameProfiler::get();
    profiler.setEnabled(true);
    profiler.commit();
    plugin.collectCausticReceivers(fixedCollect, movingCollect);
    profiler.commit();
    CHECK(fixed.commandCount() == 1 && fixed.command(0).index_count == 36,
          "the fixed receiver map contains the opaque stationary mesh");
    CHECK(moving.commandCount() == 1 && moving.command(0).index_count == 12,
          "a moving opaque mesh receives caustics even when it does not cast shadows");
    CHECK(profiler.lastJson().find("\"render.collect.mesh.depth.walks\":1.0000") != std::string::npos,
          "both caustic receiver maps are collected in one mesh walk");

    constexpr const char* animatedReceiver = R"(#pragma shader "Animated receiver"
#pragma version 300 es
#pragma feature ES_DEPTH_USES_FRAME_STATE
#pragma param u_height texture default(black)
#pragma depthinput u_height
#pragma vertexoffset
void esMaterialVertex(inout vec3 local, inout vec3 normal, in vec2 uv) {
    local.x += sin(u_time.x) + textureLod(u_height, uv, 0.0).r;
}
#pragma end
#pragma fragment
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end
)";
    auto& materials = context.materials();
    const auto animatedShader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(animatedShader, animatedReceiver, "");
    materials.registerLayout(animatedShader, MaterialStore::layoutOf(resource::ShaderParser::parse(animatedReceiver)));
    MaterialRecord animated;
    animated.shaderRef = animatedShader;
    materials.define(1, animated);
    const Entity blade = spawnMesh(registry, makeBox(resources, false, 18), {0.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    registry.patch<ecs::MeshRenderer>(blade).material = 1;
    frameContext.materials = &materials;
    const auto caster = plugin.prewarm(frameContext, registry, &blade, 1, true);
    CHECK(caster.materialAsks == 1 && caster.uniqueKeys == 1 && caster.compiles == 0,
          "a material caster still needs the stock depth variant used by the other receivers");
    fixedPool.beginFrame();
    movingPool.beginFrame();
    fixed.clear();
    moving.clear();
    plugin.collectCausticReceivers(fixedCollect, movingCollect);
    CHECK(fixed.commandCount() == 1 && moving.commandCount() == 2,
          "a time-dependent vertex hook goes into the moving receiver map even with a tracked texture");
    registry.destroy(blade);

    const auto plants = spawnMesh(registry, makeBox(resources, true), {0, 0, -20}, glm::vec3(1));
    registry.emplace<ecs::MeshInstances>(plants);
    std::vector<glm::vec3> spots;
    for (int i = 0; i < 80; ++i) spots.insert(spots.end(), {{-4, 0, 0}, {0, 0, 0}, {4, 0, 0}});
    place(registry, plants, spots);
    const auto selected = [&](f32 right) {
        frameContext.view_projection = glm::ortho(-7.0f, right, -4.0f, 4.0f, 1.0f, 100.0f);
        frustum.extractFromMatrix(frameContext.view_projection);
        fixedPool.beginFrame();
        movingPool.beginFrame();
        fixed.clear();
        moving.clear();
        plugin.collectCausticReceivers(fixedCollect, movingCollect);
        profiler.commit();
        for (u32 i = 0; i < fixed.commandCount(); ++i) {
            if (fixed.command(i).instance_count > 1) return fixed.command(i).instance_count;
        }
        return 0u;
    };
    const auto reused = [&] {
        return profiler.lastJson().find("\"render.placements.causticSelectionReused\":1.0000") != std::string::npos;
    };
    CHECK(selected(2.0f) == 160 && selected(2.0f) == 160, "a stable capture keeps its visible placement columns");
    CHECK(reused(), "the stable capture reuses its placement selection");
    CHECK(profiler.lastJson().find("\"render.water.receivers.cullReused\":3.0000") != std::string::npos,
          "a stable capture reuses coarse visibility for each retained mesh");
    CHECK(selected(-2.0f) == 80 && !reused(), "a moved caustic window selects the placements visible from the new frustum");
    CHECK(selected(2.0f) == 160, "returning the window restores its previous columns");
    moveTo(registry, plants, {4, 0, -20});
    CHECK(selected(2.0f) == 80 && !reused(), "moving the placements invalidates the selection in a stable caustic window");
    frameContext.has_view_eye = true;
    frameContext.view_eye = {0, 0, -20};
    CHECK(selected(2.0f) == 80, "a camera position alone leaves the capture's frustum selection intact");
    frameContext.view_eye = {4, 0, -20};
    CHECK(selected(2.0f) == 80 && reused(), "camera motion reuses the selection when distances are disabled");
    registry.patch<ecs::MeshInstances>(plants).shadowDistance = 1.0f;
    CHECK(selected(2.0f) == 0, "a shorter shadow distance excludes the remaining column");
    registry.patch<ecs::MeshInstances>(plants).shadowDistance = 0.0f;
    CHECK(selected(2.0f) == 80, "lifting the distance limit restores the visible caustic receivers");
    moveTo(registry, plants, {80, 0, -20});
    CHECK(selected(2.0f) == 0 && selected(2.0f) == 0, "a retained group outside the window still stays out on reuse");
    moveTo(registry, plants, {4, 0, -20});
    CHECK(selected(2.0f) == 80, "translating back into the same window refreshes cached coarse visibility");
    registry.patch<ecs::MeshRenderer>(plants).enabled = false;
    CHECK(selected(2.0f) == 0, "a disabled group is excluded even with cached visibility");
    registry.patch<ecs::MeshRenderer>(plants).enabled = true;
    CHECK(selected(2.0f) == 80, "re-enabling a group restores its caustic receivers");
    profiler.setEnabled(false);
}

void testPlainShadowTextureInputs() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    resources.init(device);
    ecs::Registry registry;
    const auto mesh = makeBox(resources, true);
    const Entity a = spawnMesh(registry, mesh, {-2.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    const Entity b = spawnMesh(registry, mesh, {2.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    const u8 pixels[4]{128, 128, 255, 255};
    const auto textureA = resources.createTexture(resource::ResourceContent::Retained, 1, 1, pixels, TextureFormat::RGBA8);
    const auto textureB = resources.createTexture(resource::ResourceContent::Retained, 1, 1, pixels, TextureFormat::RGBA8);
    registry.patch<ecs::MeshRenderer>(a).texture = textureA;
    auto& other = registry.patch<ecs::MeshRenderer>(b);
    other.texture = textureB;
    other.normalMap = textureA;

    TransientBufferPool pool(device);
    pool.init();
    DrawList list;
    const ClipState clips;
    const auto vp = glm::ortho(-10.0f, 10.0f, -10.0f, 10.0f, 0.5f, 100.0f);
    Frustum frustum;
    frustum.extractFromMatrix(vp);
    RenderFrameContext frameContext{context, resources};
    frameContext.view_projection = vp;
    RenderCollectContext collect{registry, frustum, clips, pool, list, frameContext, computeCameraView(vp)};
    MeshPlugin plugin;
    plugin.init(frameContext);
    const auto mergedCount = [&](RenderPurpose purpose) {
        frameContext.purpose = purpose;
        pool.beginFrame();
        list.clear();
        plugin.collect(collect);
        CHECK(list.commandCount() == 2, "both textured meshes reach collection");
        list.finalize(pool);
        return list.mergedDrawCallCount();
    };
    CHECK(mergedCount(RenderPurpose::Scene) == 2, "different surface textures keep separate color draws");
    CHECK(mergedCount(RenderPurpose::ShadowDepth) == 1 && list.command(0).instance_count == 2
          && list.command(0).texture_count == 0,
          "plain caster depth batches ignore color and normal textures");
}

void testShadowTextureWrites() {
    MockGfxDevice device;
    RenderContext context(device);
    context.init();
    resource::ResourceManager resources;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.addPlugin(std::make_unique<MeshPlugin>());
    frame.init(kW, kH);
    FrameProfiler::get().setEnabled(true);

    constexpr const char* source = R"(#pragma shader "Strand caster"
#pragma version 300 es
#pragma coverage u_alphaCutoff
#pragma feature SHADOW_STRAND_COVERAGE
#pragma param u_alphaCutoff float default(0.5)
#pragma param u_sharpen float default(-0.8)
#pragma param u_coverageMap texture default(white)
#pragma fragment
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end
)";
    const u8 pixels[4]{255, 255, 255, 255};
    const auto makeTexture = [&] { return resources.createTexture(resource::ResourceContent::Retained, 1, 1, pixels, TextureFormat::RGBA8); };
    const auto base = makeTexture();
    const auto coverage = makeTexture();
    const auto unrelated = makeTexture();
    auto& materials = context.materials();
    const auto shader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(shader, source, "");
    materials.registerLayout(shader, MaterialStore::layoutOf(resource::ShaderParser::parse(source)));
    MaterialRecord material;
    material.shaderRef = shader;
    materials.define(1, material);
    materials.setTexture(1, "u_coverageMap", coverage);

    ecs::Registry registry;
    const Entity caster = spawnMesh(registry, makeBox(resources, true), {0.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    auto& renderer = registry.patch<ecs::MeshRenderer>(caster);
    renderer.material = 1;
    renderer.texture = base;
    const Entity sun = registry.create();
    ecs::Transform aim;
    aim.rotation = aim.worldRotation = glm::angleAxis(glm::radians(-60.0f), glm::vec3(1.0f, 0.0f, 0.0f));
    registry.emplace<ecs::Transform>(sun, aim);
    ecs::Light light;
    light.type = static_cast<i32>(ecs::LightType::Directional);
    light.meshShadows = true;
    registry.emplace<ecs::Light>(sun, light);

    const auto vp = cameraAt({0.0f, 8.0f, 0.0f});
    for (int i = 0; i < 4; ++i) drawFrame(frame, registry, vp);
    CHECK(counter("render.shadow.reused") == 1.0, "an unchanged cutout reuses its shadow");
    const u8 transparent[4]{0, 0, 0, 0};
    const auto write = [&](resource::TextureHandle texture) {
        device.updateTexture(resources.getTexture(texture)->handle(), 0, 0, 1, 1, transparent, false);
        drawFrame(frame, registry, vp);
    };
    write(unrelated);
    CHECK(counter("render.shadow.reused") == 1.0, "an unrelated texture write keeps the shadow");
    for (const auto texture : {coverage, base}) {
        const auto before = frame.casterCacheStats();
        write(texture);
        const auto after = frame.casterCacheStats();
        CHECK(counter("render.shadow.draws") > 0.0, "a write to a cutout texture redraws its shadow");
        CHECK(before.shadowHeldBuilds == after.shadowHeldBuilds && before.shadowMoverCollects == after.shadowMoverCollects,
              "the redraw reuses both caster lists after an in-place texture write");
        drawFrame(frame, registry, vp);
        CHECK(counter("render.shadow.reused") == 1.0, "the shadow can be reused after the texture write");
    }

    const auto bakeShader = resources.createShader("vertex", "fragment", false);
    const auto projection = resources.createShader("vertex", "fragment", false);
    materials.registerLayout(bakeShader, {});
    MaterialUniformLayout projectionLayout;
    projectionLayout.textures.push_back({"u_bakeReceiverDepth", 0});
    materials.registerLayout(projection, std::move(projectionLayout));
    MaterialRecord bakeMaterial, projector;
    bakeMaterial.shaderRef = bakeShader;
    projector.shaderRef = projection;
    materials.define(2, bakeMaterial);
    materials.define(3, projector);
    const u32 surface = frame.targetManager().create(16, 16, false);
    const u32 atlas = frame.targetManager().create(48, 16, false);
    const auto bake = [&] {
        const u32 ticket = frame.queueMaterialBake(2, bakeShader.id(), surface, 0, 0, 16, 16,
                                                   {-32, -48, 64, 0}, {-16, 32, 8, 80});
        CHECK(frame.projectMaterialBake(ticket, 3, atlas, 1), "the bake projects onto the water receiver map");
        drawFrame(frame, registry, vp);
        CHECK(frame.materialBakeState(ticket) == 1, "the optical bake completes");
        return FrameProfiler::get().lastJson().find("\"render.water.causticReceivers\"") != std::string::npos;
    };
    bool sawReceiverProjection = false;
    device.observeUpdateBuffer = [&](const void* data, u32 size) {
        if (size != sizeof(FrameConstants)) return;
        FrameConstants constants;
        std::memcpy(&constants, data, sizeof(constants));
        const auto& p = constants.viewProjection;
        if (std::abs(p[0][0] - 0.025f) > 1e-6f || std::abs(p[2][1] + 0.025f) > 1e-6f) return;
        sawReceiverProjection = true;
        const auto clipZ = [&](f32 worldY) {
            const f32 relativeY = worldY - constants.renderOrigin.y - constants.renderOriginLow.y;
            return (p * glm::vec4(0.0f, relativeY, 0.0f, 1.0f)).z;
        };
        const f32 nearClip = clipDepthNearZ(device.clipDepthRange());
        CHECK(std::abs(clipZ(16.8f) - nearClip) < 1e-5f && std::abs(clipZ(-72.0f) - 1.0f) < 1e-5f,
              "the optical capture spans the device's full clip range");
        CHECK(clipZ(18.0f) < nearClip, "geometry above the optical window clips before writing depth");
    };
    CHECK(bake(), "the initial optical bake draws the fixed receiver map");
    CHECK(sawReceiverProjection, "the optical bake uploaded its receiver projection");
    CHECK(!bake(), "unchanged inputs reuse the fixed receiver map");
    device.clipRange = ClipDepthRange::ZeroToOne;
    sawReceiverProjection = false;
    device.updateTexture(resources.getTexture(coverage)->handle(), 0, 0, 1, 1, pixels, false);
    CHECK(bake(), "a strand mask pixel write redraws the fixed receiver map");
    device.observeUpdateBuffer = {};
    CHECK(sawReceiverProjection, "the optical bake uploaded its zero-to-one receiver projection");
    CHECK(!bake(), "the fixed receiver map is reusable again");

    constexpr const char* albedoSource = R"(#pragma shader "Named albedo caster"
#pragma version 300 es
#pragma coverage u_alphaCutoff
#pragma feature SHADOW_ALBEDO_COVERAGE
#pragma param u_alphaCutoff float default(0.5)
#pragma param u_useTexture float default(1)
#pragma param u_albedo texture default(white)
#pragma fragment
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end
)";
    const auto albedoShader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(albedoShader, albedoSource, "");
    materials.registerLayout(albedoShader, MaterialStore::layoutOf(resource::ShaderParser::parse(albedoSource)));
    material.shaderRef = albedoShader;
    materials.define(1, material);
    materials.setTexture(1, "u_albedo", coverage);
    for (int i = 0; i < 4; ++i) drawFrame(frame, registry, vp);
    CHECK(counter("render.shadow.reused") == 1.0, "unchanged named albedo reuses the shadow");
    write(coverage);
    CHECK(counter("render.shadow.draws") > 0.0, "changing named albedo redraws its shadow");
    CHECK(bake(), "the named albedo receiver draws a fixed map");
    CHECK(!bake(), "unchanged named albedo reuses the fixed map");
    device.updateTexture(resources.getTexture(coverage)->handle(), 0, 0, 1, 1, pixels, false);
    CHECK(bake(), "changing named albedo redraws the fixed receiver map");
    CHECK(!bake(), "the fixed receiver map is reusable after the albedo write");

    constexpr const char* layeredSource = R"(#pragma shader "Layered height"
#pragma version 300 es
#pragma param u_height texture default(black)
#pragma param u_paint texture default(black)
#pragma depthinput u_paint
#pragma depthinput u_height
#pragma vertexoffset
void esMaterialVertex(inout vec3 local, inout vec3 normal, in vec2 uv) {
    local.y += textureLod(u_height, uv, 0.0).r + textureLod(u_paint, uv, 0.0).r;
}
#pragma end
#pragma fragment
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end
)";
    const auto layeredShader = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(layeredShader, layeredSource, "");
    materials.registerLayout(layeredShader, MaterialStore::layoutOf(resource::ShaderParser::parse(layeredSource)));
    material.shaderRef = layeredShader;
    materials.define(1, material);
    materials.setTexture(1, "u_height", base);
    materials.setTexture(1, "u_paint", coverage);
    CHECK(bake(), "the layered receiver redraws with its displacement shader");
    CHECK(!bake(), "unchanged displacement textures reuse the fixed receiver map");
    for (const auto texture : {coverage, base}) {
        device.updateTexture(resources.getTexture(texture)->handle(), 0, 0, 1, 1, pixels, false);
        CHECK(bake(), "changing either vertex texture redraws the fixed receiver map");
        CHECK(!bake(), "the layered receiver is reusable after the write");
    }

    material.shaderRef = shader;
    materials.define(1, material);
    materials.setTexture(1, "u_coverageMap", coverage);
    for (int i = 0; i < 3; ++i) drawFrame(frame, registry, vp);
    const auto beforeRelease = frame.casterCacheStats();
    resources.releaseTexture(coverage);
    drawFrame(frame, registry, vp);
    CHECK(frame.casterCacheStats().shadowHeldBuilds > beforeRelease.shadowHeldBuilds,
          "a retired coverage texture resolves its shadow bindings again");
}

void testMaterialProgramSelection() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.addPlugin(std::make_unique<MeshPlugin>());
    frame.init(kW, kH);

    constexpr const char* source = R"(#pragma shader "Mesh variant"
#pragma version 300 es
#pragma domain Unlit
#pragma fragment
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end
)";
    auto& materials = context.materials();
    const auto a = resources.createShader("vertex", "fragment", false);
    const auto b = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(a, source, "");
    materials.rememberSource(b, source, "");
    MaterialRecord record;
    record.shaderRef = a;
    materials.define(1, record);
    record.shaderRef = b;
    materials.define(129, record);

    const auto box = makeBox(resources, true);
    const auto withoutNormals = makeBox(resources);
    const auto add = [&](resource::MeshHandle geometry, u32 material, f32 x) {
        const Entity e = spawnMesh(registry, geometry, {x, 0.0f, -20.0f}, glm::vec3(1.0f));
        registry.patch<ecs::MeshRenderer>(e).material = material;
        return e;
    };
    const Entity first = add(box, 1, -4.0f);
    add(withoutNormals, 1, -2.0f);
    add(box, 129, 2.0f);
    add(box, 1, 4.0f);

    const auto vp = cameraAt({0.0f, 8.0f, 0.0f});
    auto& capture = frame.frameCapture();
    const auto saw = [&](u32 material, u32 program) {
        for (u32 i = 0; i < capture.getRecordCount(); ++i) {
            const auto& draw = capture.getRecords()[i];
            if (draw.material_id == material && draw.shader_id == program) return true;
        }
        return false;
    };
    const MeshDocumentRecord row{box.id(), 1, 0, 0, 1};
    const auto ready = frame.prewarmDocument(&row, 1);
    CHECK(ready.materialAsks == 1 && ready.materialCompiles == 1 && ready.uniqueKeys == 0 && ready.compiles == 0,
          "preparing a material mesh builds only its material colour program");
    const auto live = frame.prewarmPrograms(registry, &first, 1);
    CHECK(live.requirementDigest() == ready.requirementDigest() && live.compiles == 0 && live.materialCompiles == 0,
          "the live mesh reuses the program prepared from its document");
    const u32 normal = materials.meshProgram(1, resources, true);
    const u32 plain = materials.meshProgram(1, resources);
    const u32 other = materials.meshProgram(129, resources, true);
    const u32 otherPlain = materials.meshProgram(129, resources);
    FrameProfiler::get().setEnabled(true);
    capture.requestCapture();
    drawFrame(frame, registry, vp);
    CHECK(normal && plain && other && normal != plain && normal != other
          && saw(1, normal) && saw(1, plain) && saw(129, other),
          "geometry shape and material identity select the submitted program");
    CHECK(counter("render.mesh.programCompiles") == 0.0,
          "drawing the two material shapes leaves both stock colour programs cold");

    materials.define(1, {});
    const auto fallback = frame.prewarmDocument(&row, 1);
    CHECK(fallback.uniqueKeys == 1 && fallback.compiles == 1 && fallback.requirementDigest() != ready.requirementDigest(),
          "a missing material program makes the stock variant a preparation requirement");
    capture.requestCapture();
    drawFrame(frame, registry, vp);
    std::set<u32> fallbackPrograms;
    for (u32 i = 0; i < capture.getRecordCount(); ++i) {
        const auto& draw = capture.getRecords()[i];
        if (draw.material_id == 0 && draw.shader_id != 0) fallbackPrograms.insert(draw.shader_id);
    }
    CHECK(counter("render.mesh.programCompiles") == 1.0 && fallbackPrograms.size() == 2 && saw(129, other),
          "both fallback shapes draw alongside a working material and only the unprepared one compiles");

    materials.define(1, record);
    capture.requestCapture();
    drawFrame(frame, registry, vp);
    CHECK(saw(1, other) && saw(1, otherPlain) && !saw(1, normal) && !saw(1, plain),
          "a material redefined between collects uses its new shader in the next frame");

    MaterialUniformLayout layout;
    layout.blockSize = 16;
    layout.coverageParam = "u_coverage";
    layout.params.push_back(MaterialParamSlot{"u_coverage", 0, 1});
    materials.registerLayout(b, layout);
    f32 coverage = 1.0f;
    materials.setUniform(1, "u_coverage", &coverage, 1);
    drawFrame(frame, registry, vp);
    CHECK(counter("render.prepass.cutout") == 0.0 && counter("render.prepass.taken") == 0.0
          && counter("render.prepass.draws") == 0.0,
          "the default scene collect does not prepare depth prepass programs");
    frame.beginFrame();
    frame.setCollectView(&vp);
    frame.begin(vp);
    frame.collectAll(registry);
    frame.end();
    const auto replay = [&] {
        if (!frame.beginReplay(vp, 0, {})) return false;
        frame.collectAll(registry, true, true);
        frame.end();
        return true;
    };
    CHECK(replay(), "a second view can reuse a collect with the depth prepass off");
    frame.setDepthPrepass(true);
    CHECK(!replay(), "enabling the prepass requires collecting a fresh list");
    frame.begin(vp);
    frame.collectAll(registry);
    frame.end();
    CHECK(replay(), "a fresh list with the depth prepass can be replayed");
    frame.endFrame();
    CHECK(counter("render.prepass.draws") > 0.0, "the fresh list has depth prepass draws");

    drawFrame(frame, registry, vp);
    CHECK(counter("render.prepass.cutout") == 3.0 && counter("render.prepass.taken") == 1.0,
          "coverage uses the material's own param across shapes and colliding material IDs");
    coverage = 0.0f;
    materials.setUniform(1, "u_coverage", &coverage, 1);
    drawFrame(frame, registry, vp);
    CHECK(counter("render.prepass.cutout") == 0.0 && counter("render.prepass.taken") == 4.0,
          "turning coverage off changes the prepass on the next collect");

    constexpr const char* modelSource = R"(#pragma shader "Model"
#pragma version 300 es
#pragma domain Unlit
#pragma param u_alphaCutoff float default(0.5)
#pragma coverage u_alphaCutoff
#pragma fragment
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end
)";
    const auto model = resources.createShader("vertex", "fragment", false);
    materials.rememberSource(model, modelSource, "");
    layout.coverageParam = "u_alphaCutoff";
    layout.params[0].name = "u_alphaCutoff";
    layout.params[0].defaults[0] = 0.5f;
    materials.registerLayout(model, layout);
    record.shaderRef = model;
    materials.define(1, record);
    coverage = 1.0f;
    materials.setUniform(129, "u_coverage", &coverage, 1);
    frame.setDepthPrepass(true);
    const u32 normalDepth = materials.prepassCoverageProgram(1, resources, true, false, false);
    const u32 plainDepth = materials.prepassCoverageProgram(1, resources, false, false, false);
    bool sawNormal = false, sawPlain = false;
    device.observeDrawElementsInstanced = [&](const PipelineDesc& desc) {
        if (desc.colorWrite) return;
        sawNormal |= desc.program == ShaderHandle{normalDepth};
        sawPlain |= desc.program == ShaderHandle{plainDepth};
    };
    drawFrame(frame, registry, vp);
    CHECK(counter("render.prepass.cutout") == 1.0 && counter("render.prepass.taken") == 3.0,
          "a supported coverage depth program stays distinct from a colliding material's unsupported one");
    CHECK(normalDepth && plainDepth && normalDepth != plainDepth && sawNormal && sawPlain,
          "the coverage depth draws use the two geometry variants of the same material");
    FrameProfiler::get().setEnabled(false);
}

void testDepthPrepassCaptureEntries() {
    struct TwoMeshRanges final : RenderTypePlugin {
        u32 program = 0;

        void collect(RenderCollectContext& ctx) override {
            DrawCommand draw;
            draw.shader_id = draw.depth_shader_id = program;
            draw.layout_id = LayoutId::MeshInstance;
            draw.vertex_buffer = BufferHandle{23};
            draw.index_buffer = BufferHandle{24};
            draw.blend_mode = BlendMode::None;
            draw.stage = RenderStage::Opaque;
            draw.depth_test = true;
            draw.index_count = 3;
            draw.instance_count = 1;
            for (u32 range = 0; range < 2; ++range) {
                draw.index_offset = range * 3;
                auto* record = ctx.buffer_pool.allocMeshRecords(MESH_INSTANCE_STRIDE, draw.vertex_byte_offset);
                std::memset(record, 0, MESH_INSTANCE_STRIDE);
                ctx.draw_list.push(draw);
            }
        }
    };

    MockGfxDevice device;
    device.multiDrawSupported = true;
    RenderContext context(device);
    context.init();
    resource::ResourceManager resources;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    auto plugin = std::make_unique<TwoMeshRanges>();
    const auto shader = resources.createShader("vertex", "fragment", false);
    plugin->program = resources.getShader(shader)->getProgramId();
    frame.addPlugin(std::move(plugin));
    frame.init(kW, kH);
    frame.setDepthPrepass(true);
    FrameProfiler::get().setEnabled(true);

    ecs::Registry registry;
    const auto vp = cameraAt({0.0f, 8.0f, 0.0f});
    drawFrame(frame, registry, vp);
    CHECK(counter("render.multiDraw.calls") > 0, "the mesh ranges can be submitted as a multi-draw run");

    std::vector<std::pair<BufferHandle, u32>> depthEntries, colorEntries;
    device.observeDrawElementsInstanced = [&](const PipelineDesc& pipeline) {
        auto& entries = pipeline.depthPrepass ? depthEntries : colorEntries;
        entries.emplace_back(device.lastUniformBuffer, device.lastUniformOffset);
    };
    auto& capture = frame.frameCapture();
    capture.requestCapture();
    drawFrame(frame, registry, vp);
    CHECK(capture.getRecordCount() == 2, "capture records each color draw once");
    CHECK(depthEntries.size() == 2 && depthEntries[0] != depthEntries[1] && colorEntries == depthEntries,
          "both captured draws use the same distinct instance entries in depth and color");
}

void testMeshTextureWants() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.addPlugin(std::make_unique<MeshPlugin>());
    frame.init(kW, kH);

    const auto box = makeBox(resources, true);
    const Entity single = spawnMesh(registry, box, {-4.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    const Entity placed = spawnMesh(registry, box, {4.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    registry.emplace<ecs::MeshInstances>(placed);
    place(registry, placed, {{0.0f, 0.0f, 0.0f}, {2.0f, 0.0f, 0.0f}});
    const auto vp = cameraAt({0.0f, 8.0f, 0.0f});
    drawFrame(frame, registry, vp);
    CHECK(frame.takeTextureWants().empty(), "untextured geometry asks for no texture data");
    CHECK(frame.stats().triangles == 36, "the mesh and its two placements draw without a distance limit");
    registry.patch<ecs::MeshInstances>(placed).drawDistance = 1.0f;
    drawFrame(frame, registry, vp);
    CHECK(frame.stats().triangles == 12, "untextured placements still respect a distance limit");
    registry.patch<ecs::MeshInstances>(placed).drawDistance = 0.0f;

    MaterialRecord material;
    material.textures.set(8, resource::TextureHandle(702));
    context.materials().define(1, material);
    auto& singleMesh = registry.patch<ecs::MeshRenderer>(single);
    singleMesh.texture = resource::TextureHandle(701);
    singleMesh.material = 1;
    registry.patch<ecs::MeshRenderer>(placed).normalMap = resource::TextureHandle(703);

    // The fixture has no UV density, so textured geometry must ask for the full texture.
    for (int i = 0; i < 2; ++i) {
        drawFrame(frame, registry, vp);
        const auto wants = frame.takeTextureWants();
        CHECK(wants.find("701:1000000000") != std::string::npos
              && wants.find("702:1000000000") != std::string::npos
              && wants.find("703:1000000000") != std::string::npos,
              "mesh, material, and placed normal map ask for full textures without UV density");
    }

    drawFrame(frame, registry, vp);
    CHECK(frame.setQualityValue("textureStreaming", 0.0f), "texture streaming is a renderer quality value");
    CHECK(frame.takeTextureWants().empty(), "turning streaming off discards queued texture demand");
    drawFrame(frame, registry, vp);
    CHECK(frame.takeTextureWants().empty(), "disabled streaming collects no mesh or placement texture demand");
    CHECK(frame.stats().triangles == 36, "streaming does not affect the selected draws");
    CHECK(frame.setQualityValue("textureStreaming", 1.0f), "texture streaming can resume");
    drawFrame(frame, registry, vp);
    const auto resumed = frame.takeTextureWants();
    CHECK(resumed.find("701:") != std::string::npos && resumed.find("703:") != std::string::npos,
          "re-enabled streaming collects both regular and placement demands again");

    resources.getMesh(box)->uvDensity = 1.0f;
    const auto meshSideAt = [&](const glm::vec3& eye) {
        drawFrame(frame, registry, cameraAt(eye));
        const auto wants = frame.takeTextureWants();
        const auto at = wants.find("701:");
        return at == std::string::npos ? 0ul : std::strtoul(wants.c_str() + at + 4, nullptr, 10);
    };
    const auto far = meshSideAt({0.0f, 8.0f, 10.0f});
    const auto near = meshSideAt({0.0f, 8.0f, -8.0f});
    CHECK(far > 0 && near > far && near < 1000000000ul,
          "a texture with UV density requests more texels as its mesh gets closer");

    auto& set = registry.patch<ecs::MeshInstances>(placed);
    set.transforms[16] = set.transforms[21] = set.transforms[26] = 2.0f;
    set.transforms[19] = set.originMax.x = 3.0f;
    set.maxScale = 2.0f;
    const auto orthoWants = [&](f32 z, f32 size, f32 x = 0.0f, f32 aspect = 2.0f) {
        const glm::vec3 eye(x, 0.0f, z);
        const glm::mat4 view = glm::lookAt(eye, eye + glm::vec3(0.0f, 0.0f, -1.0f), glm::vec3(0.0f, 1.0f, 0.0f));
        drawFrame(frame, registry, glm::ortho(-size * aspect, size * aspect, -size, size, 0.5f, 200.0f) * view);
        const auto wants = frame.takeTextureWants();
        const auto side = [&](const char* key) {
            const auto at = wants.find(key);
            return at == std::string::npos ? 0ul : std::strtoul(wants.c_str() + at + 4, nullptr, 10);
        };
        return std::array{side("701:"), side("703:")};
    };
    const std::array wide{4ul, 8ul};
    CHECK(orthoWants(10.0f, 8.0f) == wide && orthoWants(-8.0f, 8.0f) == wide,
          "orthographic texture demand uses object scale, not camera depth, for meshes and placements");
    const std::array zoom{8ul, 16ul};
    CHECK(orthoWants(10.0f, 4.0f, 0.0f, 3.0f) == zoom,
          "orthographic zoom grows texture demand");
    const std::array cropped{0ul, 16ul};
    CHECK(orthoWants(10.0f, 2.0f, 2.5f, 1.0f) == cropped,
          "orthographic placed demand uses the scale of visible placements");
    registry.setChangeAudit(true);
    CHECK(orthoWants(10.0f, 8.0f) == wide,
          "uncached orthographic placement collection reports the same texture sizes");
}

void testPlacementHandoff() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.addPlugin(std::make_unique<MeshPlugin>());
    frame.init(kW, kH);

    constexpr u32 count = 64;
    const auto near = spawnMesh(registry, makeBox(resources, true), {0, 0, -20}, glm::vec3(1.0f));
    const auto far = spawnMesh(registry, makeBox(resources, true, 6), {0, 0, -20}, glm::vec3(2.0f));
    registry.emplace<ecs::MeshInstances>(near).drawDistance = 20.0f;
    auto& farSet = registry.emplace<ecs::MeshInstances>(far);
    farSet.minDistance = 20.0f;
    farSet.drawDistance = 50.0f;
    place(registry, near, std::vector(count, glm::vec3(0.0f)));
    place(registry, far, std::vector(count, glm::vec3(0.0f)));
    const auto perspective = glm::perspective(glm::radians(60.0f), 1.0f, 1.0f, 100.0f);

    drawFrame(frame, registry, perspective);
    CHECK(frame.stats().triangles == count * 14, "ordinary distance limits still retain both intersecting bounds");
    registry.patch<ecs::MeshInstances>(near).distanceRange = ecs::MeshInstanceRange::NearBand;
    registry.patch<ecs::MeshInstances>(far).distanceRange = ecs::MeshInstanceRange::FarBand;
    drawFrame(frame, registry, perspective);
    CHECK(frame.stats().triangles == count * 2, "changing range mode hands the exact boundary to the proxy");

    for (bool audit : {false, true}) {
        registry.setChangeAudit(audit);
        const auto at = [&](f32 distance) {
            moveTo(registry, near, {0, 0, -distance});
            moveTo(registry, far, {0, 0, -distance});
            drawFrame(frame, registry, perspective);
            return frame.stats().triangles;
        };
        CHECK(at(19.5f) == count * 12, "only the detailed placements draw before the boundary");
        CHECK(at(20.0f) == count * 2, "only the proxies draw on the boundary");
        CHECK(at(20.5f) == count * 2, "only the proxies draw after the boundary");
        CHECK(at(51.0f) == count * 2, "the proxies' outer limit still considers their bounds");
        CHECK(at(54.0f) == 0, "proxies wholly outside their outer limit are culled");
    }

    // A field can have several thinner versions of the same plant. The middle one shares both edges.
    const auto middle = spawnMesh(registry, makeBox(resources, true, 12), {0, 0, -20}, glm::vec3(1.5f));
    auto& middleSet = registry.emplace<ecs::MeshInstances>(middle);
    middleSet.minDistance = 20.0f;
    middleSet.drawDistance = 30.0f;
    middleSet.distanceRange = ecs::MeshInstanceRange::MiddleBand;
    registry.patch<ecs::MeshInstances>(far).minDistance = 30.0f;
    place(registry, middle, std::vector(count, glm::vec3(0.0f)));
    for (bool audit : {false, true}) {
        registry.setChangeAudit(audit);
        const auto at = [&](f32 distance) {
            for (auto entity : {near, middle, far}) moveTo(registry, entity, {0, 0, -distance});
            drawFrame(frame, registry, perspective);
            return frame.stats().triangles;
        };
        CHECK(at(19.5f) == count * 12, "a middle band does not overlap its predecessor");
        CHECK(at(20.0f) == count * 4, "a middle band owns its lower edge");
        CHECK(at(29.5f) == count * 4, "a middle band draws up to its upper edge");
        CHECK(at(30.0f) == count * 2, "a middle band hands its upper edge to the next band");
        CHECK(at(30.5f) == count * 2, "a middle band does not overlap its successor");
    }
}

void testPlacementCulling() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    auto plugin = std::make_unique<MeshPlugin>();
    const MeshPlugin& meshPlugin = *plugin;
    frame.addPlugin(std::move(plugin));
    frame.init(kW, kH);

    const auto box = makeBox(resources, true);
    const Entity placed = spawnMesh(registry, box, {0.0f, 0.0f, -20.0f}, glm::vec3(1.0f));
    registry.emplace<ecs::MeshInstances>(placed);
    place(registry, placed, {{-4.0f, 0.0f, 0.0f}, {0.0f, 0.0f, 0.0f}, {4.0f, 0.0f, 0.0f}});

    const auto wide = glm::ortho(-7.0f, 7.0f, -4.0f, 4.0f, 1.0f, 100.0f);
    const auto narrow = glm::ortho(-7.0f, 2.0f, -4.0f, 4.0f, 1.0f, 100.0f);
    glm::vec3 lo, hi;
    const auto cached = [&] {
        return meshPlugin.cachedPlacementBounds(registry, placed, PlacementMeshes{{resources.getMesh(box), nullptr, nullptr}}, 0.0f, lo, hi);
    };
    CHECK(!cached(), "a set that has not been collected has no cached bounds");
    drawFrame(frame, registry, wide);
    drawFrame(frame, registry, wide);
    CHECK(cached() && lo == glm::vec3(-5.0f, -1.0f, -21.0f) && hi == glm::vec3(5.0f, 1.0f, -19.0f),
          "the cached bounds cover all placements in world space");
    CHECK(frame.stats().triangles == 36, "a wholly visible placement set draws all its records");

    // Grow the proxy array around a live placement group. Plain meshes never own placement bounds.
    std::vector<Entity> rigid;
    for (int i = 0; i < 64; ++i) rigid.push_back(spawnMesh(registry, box, {0.0f, 0.0f, -20.0f}, glm::vec3(1.0f)));
    drawFrame(frame, registry, wide);
    CHECK(frame.stats().triangles == 36 + 64 * 12 && cached(), "proxy growth preserves placement records and bounds");
    CHECK(!meshPlugin.cachedPlacementBounds(registry, rigid.front(), PlacementMeshes{{resources.getMesh(box), nullptr, nullptr}},
                                            0.0f, lo, hi), "a rigid neighbour has no placement bounds");
    for (Entity e : rigid) registry.destroy(e);

    drawFrame(frame, registry, narrow);
    CHECK(frame.stats().triangles == 24, "a narrower view rejects only the placement outside it");
    drawFrame(frame, registry, wide);
    CHECK(frame.stats().triangles == 36, "returning to a wide view restores the full set");

    place(registry, placed, {{-4.0f, 0.0f, 0.0f}, {0.0f, 0.0f, 0.0f}, {9.0f, 0.0f, 0.0f}});
    CHECK(!cached(), "edited placement data cannot reuse the old bounds");
    drawFrame(frame, registry, wide);
    CHECK(frame.stats().triangles == 24, "editing placements invalidates the set's bounds");
    CHECK(cached() && hi.x == 10.0f, "the updated bounds include placements outside the scene camera");

    registry.remove<ecs::MeshInstances>(placed);
    drawFrame(frame, registry, wide);
    CHECK(frame.stats().triangles == 12 && !cached(), "removing placements restores the single mesh");
    registry.emplace<ecs::MeshInstances>(placed);
    drawFrame(frame, registry, wide);
    CHECK(frame.stats().triangles == 0, "an empty placement set suppresses the single mesh");
    place(registry, placed, {{-4.0f, 0.0f, 0.0f}, {0.0f, 0.0f, 0.0f}, {9.0f, 0.0f, 0.0f}});
    drawFrame(frame, registry, wide);
    CHECK(frame.stats().triangles == 24 && cached(), "adding records rebuilds a visible placement group");

    // Audit frozen and freshly derived instance records after translating a group
    // with a non-uniform, reflected basis and a shifted local bounding box.
    resources.getMesh(box)->localMin.x += 0.25f;
    resources.getMesh(box)->localMax.x += 0.25f;
    auto& transform = registry.patch<ecs::Transform>(placed);
    transform.scale = transform.worldScale = {-0.8f, 1.6f, 0.9f};
    transform.rotation = transform.worldRotation = glm::angleAxis(0.26f, glm::vec3(0.0f, 0.0f, 1.0f));
    CHECK(!cached(), "an edited parent transform cannot reuse the old bounds");
    drawFrame(frame, registry, wide);
    registry.setChangeAudit(true);
    FrameProfiler::get().setEnabled(true);
    moveTo(registry, placed, {-0.65f, 0.15f, -19.5f});
    drawFrame(frame, registry, wide);
    drawFrame(frame, registry, wide);
    CHECK(counter("render.mesh.proxy.kept") >= 1.0 && counter("render.mesh.proxy.stale") == 0.0,
          "translated placement records and bounds agree with full derivation");
    moveTo(registry, placed, {80.0f, 0.0f, -20.0f});
    drawFrame(frame, registry, wide);
    CHECK(frame.stats().triangles == 0, "translating the placement group out of view culls it");
    registry.setChangeAudit(false);
    FrameProfiler::get().setEnabled(false);
}

void testLargePlacementViewSelection() {
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.addPlugin(std::make_unique<MeshPlugin>());
    frame.init(kW, kH);

    const auto box = makeBox(resources, true);
    const auto placed = spawnMesh(registry, box, {0, 0, -20}, glm::vec3(1));
    registry.emplace<ecs::MeshInstances>(placed);
    std::vector<glm::vec3> spots;
    for (int i = 0; i < 80; ++i) spots.insert(spots.end(), {{-4, 0, 0}, {0, 0, 0}, {4, 0, 0}});
    place(registry, placed, spots);
    FrameProfiler::get().setEnabled(true);
    const auto narrow = glm::ortho(-7.0f, 2.0f, -4.0f, 4.0f, 1.0f, 100.0f);
    const auto left = glm::ortho(-7.0f, -2.0f, -4.0f, 4.0f, 1.0f, 100.0f);
    drawFrame(frame, registry, narrow);
    CHECK(frame.stats().triangles == 1920, "the narrow view takes the first two columns");
    CHECK(counter("render.placements.lod0Triangles") == 1920.0, "the scene counts its visible base triangles");
    drawFrame(frame, registry, narrow);
    CHECK(frame.stats().triangles == 1920, "the same view keeps both columns");
    CHECK(FrameProfiler::get().lastJson().find("\"render.placements.selectionReused\":1") != std::string::npos,
          "the second pass reuses the previous selection");
    drawFrame(frame, registry, left);
    CHECK(frame.stats().triangles == 960, "a changed frustum takes only the left column");
    drawFrame(frame, registry, narrow);
    CHECK(frame.stats().triangles == 1920, "switching the view back restores both columns");
    moveTo(registry, placed, {4, 0, -20});
    drawFrame(frame, registry, narrow);
    CHECK(frame.stats().triangles == 960, "moving the group changes the selection in the same view");
    registry.patch<ecs::MeshRenderer>(placed).texture = resource::TextureHandle(701);
    const auto perspective = cameraAt({0, 8, 0});
    drawFrame(frame, registry, perspective);
    CHECK(frame.stats().triangles > 0, "the placements are visible in perspective");
    const std::string wants = frame.takeTextureWants();
    drawFrame(frame, registry, perspective);
    CHECK(!wants.empty() && frame.takeTextureWants() == wants, "reused selection keeps the texture reach");
    registry.patch<ecs::MeshInstances>(placed).drawDistance = 1.0f;
    drawFrame(frame, registry, perspective);
    CHECK(frame.stats().triangles == 0, "changing the distance limit discards the old selection");
    CHECK(counter("render.mesh.emptyPlacementSets") == 1.0, "the group reached per-placement culling");
    CHECK(counter("render.mesh.programAsks") == 0.0, "an empty placement set does not ask for a draw program");

    const auto coarse = makeBox(resources, true, 3);
    auto& instances = registry.patch<ecs::MeshInstances>(placed);
    instances.drawDistance = 0.0f;
    instances.lod1Mesh = coarse;
    instances.lodDistance = 1.0f;
    drawFrame(frame, registry, perspective);
    const auto coarseTriangles = frame.stats().triangles;
    CHECK(coarseTriangles > 0, "the placement set draws its coarse mesh past the LOD distance");
    CHECK(counter("render.mesh.programAsks") == 1.0, "a visible placement set asks for a draw program again");
    CHECK(counter("render.placements.lod1Triangles") == coarseTriangles,
          "the scene counts the coarse mesh's triangles at LOD 1");
    auto& coarseInstance = registry.patch<ecs::MeshInstances>(placed);
    coarseInstance.lod2Mesh = coarse;
    coarseInstance.lod2Distance = 2.0f;
    drawFrame(frame, registry, perspective);
    CHECK(counter("render.placements.lod1Triangles") == 0.0 && counter("render.placements.lod2Triangles") == coarseTriangles,
          "a mesh shared by two LODs is counted at the level selected for the draw");
    makeBox(resources, true);
    drawFrame(frame, registry, perspective);
    CHECK(frame.stats().triangles == coarseTriangles && counter("render.mesh.proxy.built") == 0.0,
          "creating an unrelated mesh preserves the retained placement data");
    resources.releaseMesh(coarse);
    drawFrame(frame, registry, perspective);
    CHECK(frame.stats().triangles == coarseTriangles * 12,
          "releasing the coarse mesh falls back to the resident full mesh");
    resources.releaseMesh(box);
    drawFrame(frame, registry, perspective);
    CHECK(frame.stats().triangles == 0, "releasing the resident mesh removes the retained placements");
    FrameProfiler::get().setEnabled(false);
}

void testPlacementPlaneMask() {
    Frustum frustum{};
    frustum.extractFromMatrix(glm::ortho(-10.0f, 10.0f, -5.0f, 5.0f, 1.0f, 20.0f));
    CHECK(frustum.remainingAABBPlanes({-1, -1, -8}, {1, 1, -4}) == 0,
          "a contained group needs no child plane tests");
    const u32 crossing = frustum.remainingAABBPlanes({-12, -1, -8}, {-8, 1, -4});
    CHECK(crossing == 1u, "a group crossing the left edge keeps only the left plane");
    for (f32 x : {-11.5f, -10.5f, -10.25f, -10.0f, -8.5f}) {
        const glm::vec3 center{x, 0, -6};
        const glm::vec3 half{0.25f, 0.25f, 0.25f};
        CHECK(frustum.intersectsAABB(center, half, crossing) == frustum.intersectsAABB(center, half),
              "the mask agrees with the full test on either side and on the boundary");
    }
    CHECK((frustum.remainingAABBPlanes({-1, -1, -8}, {10, 1, -4}) & (1u << 1)) != 0,
          "a tangent group leaves its boundary plane for the child test");

    const f32 mapEdge = 10000000.0f;
    Frustum large{};
    for (auto& plane : large.planes) plane = {{1, 0, 0}, -mapEdge};
    CHECK(large.remainingAABBPlanes({mapEdge + 2, -1, -8}, {mapEdge + 4, 1, -4}) == Frustum::kAllPlanes,
          "large coordinates keep planes where subtraction is near its rounding error");
}

}  // namespace

int main() {
    testDistantOrthoFrame();
    testRigidMeshRecords();
    testMeshProbeActivation();
    testCausticReceiverLists();
    testMaterialProgramSelection();
    testPlainShadowTextureInputs();
    testShadowTextureWrites();
    testDepthPrepassCaptureEntries();
    testMeshTextureWants();
    testPlacementHandoff();
    testPlacementCulling();
    testLargePlacementViewSelection();
    testPlacementPlaneMask();
    MockGfxDevice device;
    RenderContext context(device);
    resource::ResourceManager resources;
    ecs::Registry registry;
    resources.init(device);
    RenderFrame frame(device, context, resources);
    frame.addPlugin(std::make_unique<MeshPlugin>());
    frame.init(kW, kH);
    FrameProfiler::get().setEnabled(true);
    testPostProcessParamReuse(device, context, resources, frame, registry);

    const resource::ShaderHandle rainShader(0x7a11u);
    MaterialUniformLayout rain;
    rain.blockSize = 16;
    MaterialParamSlot shelter;
    shelter.name = "u_shelterRange";
    shelter.defaults[0] = 40.0f;
    rain.params.push_back(shelter);
    MaterialTextureSlot cover;
    cover.name = "u_rainCover";
    rain.textures.push_back(cover);
    context.materials().registerLayout(rainShader, rain);
    PostProcessPipeline* post = frame.postProcess();
    const bool coverOn = post != nullptr && [&] {
        post->addPass("rain", rainShader);
        const f32 values[]{80.0f, 40.0f};
        CHECK(post->setPassUniformFloats("rain", "u_shelterRange\nu_shelterRange", values, 2),
              "batched float uniforms accept repeated names in order");
        CHECK(!post->setPassUniformFloats("rain", "u_shelterRange", values, 2),
              "a batch with mismatched names is rejected before writing");
        CHECK(post->getPass("rain")->floatUniforms.at("u_shelterRange") == 40.0f,
              "the latest value wins and a rejected batch preserves it");
        return post->isEngaged() && post->coverWanted();
    }();

    const resource::MeshHandle box = makeBox(resources);
    const glm::mat4 vp = cameraAt(glm::vec3(0.0f, 8.0f, 0.0f));
    if (coverOn) {
        const auto shader = resources.createShader("vertex", "fragment", false);
        const auto parsed = resource::ShaderParser::parse(R"(#pragma shader "Cover reader"
#pragma version 300 es
#pragma domain Unlit
#pragma param u_rainCover texture default(white)
#pragma depthinput u_rainCover
#pragma vertexoffset
void esMaterialVertex(inout vec3 p, inout vec3 n, in vec2 uv) { p.y += textureLod(u_rainCover, uv, 0.0).r; }
#pragma end
#pragma fragment
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
#pragma end
)");
        context.materials().registerLayout(shader, MaterialStore::layoutOf(parsed));
        constexpr u32 readerMaterial = 71;
        MaterialRecord reader;
        reader.shaderRef = shader;
        context.materials().define(readerMaterial, reader);
        const Entity e = spawnMesh(registry, box, glm::vec3(0.0f, 0.0f, -20.0f), glm::vec3(1.0f));
        auto& mesh = registry.patch<ecs::MeshRenderer>(e);
        mesh.material = readerMaterial;
        mesh.opaque = false;
        mesh.castShadows = false;
        drawFrame(frame, registry, vp);
        CHECK(frame.casterCacheStats().coverDraws == 0, "precipitation cannot draw into the map it samples");
        registry.patch<ecs::MeshRenderer>(e).material = 0;
        drawFrame(frame, registry, vp);
        CHECK(frame.casterCacheStats().coverDraws == 1, "a transparent roof that casts no shadow still shelters the scene");
        registry.destroy(e);
    }
    spawnMesh(registry, box, glm::vec3(0.0f, -1.0f, -20.0f), glm::vec3(30.0f, 0.5f, 30.0f));
    const Entity still = spawnMesh(registry, box, glm::vec3(-4.0f, 1.0f, -20.0f), glm::vec3(1.0f));
    const Entity crate = spawnMesh(registry, box, glm::vec3(4.0f, 1.0f, -20.0f), glm::vec3(1.0f));
    const Entity water = spawnMesh(registry, box, glm::vec3(0.0f, -0.9f, -19.0f), glm::vec3(0.15f));
    auto& waterMesh = registry.patch<ecs::MeshRenderer>(water);
    waterMesh.material = 91;
    waterMesh.opaque = false;
    waterMesh.castShadows = false;
    registry.patch<ecs::MeshRenderer>(still).material = 92;
    context.materials().define(91, MaterialRecord{});
    context.materials().define(92, MaterialRecord{});
    const Entity plants = spawnMesh(registry, box, glm::vec3(0.0f, 0.0f, -18.0f), glm::vec3(0.3f));
    registry.emplace<ecs::MeshInstances>(plants);
    place(registry, plants, {{-2.0f, 0.0f, 0.0f}, {0.0f, 0.0f, 0.0f}, {2.0f, 0.0f, 0.0f}});

    const Entity sun = registry.create();
    ecs::Transform aim;
    aim.rotation = aim.worldRotation = glm::angleAxis(glm::radians(-60.0f), glm::vec3(1.0f, 0.0f, 0.0f));
    registry.emplace<ecs::Transform>(sun, aim);
    ecs::Light light;
    light.type = static_cast<i32>(ecs::LightType::Directional);
    light.meshShadows = true;
    registry.emplace<ecs::Light>(sun, light);

    device.setSkipPendingPrograms(true);
    device.programsReady = false;
    for (int i = 0; i < 3; ++i) drawFrame(frame, registry, vp);
    const auto pending = frame.casterCacheStats();
    device.programsReady = true;
    drawFrame(frame, registry, vp);
    CHECK(counter("render.shadow.reused") == 0.0 && counter("render.shadow.draws") > 0.0,
          "static shadow tiles retry their casters when the shader becomes ready");
    if (coverOn) CHECK(frame.casterCacheStats().coverDraws == pending.coverDraws + 1,
                       "the rain cover retries its casters too");
    drawFrame(frame, registry, vp);
    CHECK(counter("render.shadow.reused") == 1.0, "the complete static shadow atlas can be reused again");
    CHECK(counter("render.shadow.placementBoundsReused") >= 1.0, "shadow planning reuses the mesh placement bounds");
    for (int i = 0; i < 4; ++i) drawFrame(frame, registry, vp);
    const auto settled = frame.casterCacheStats();
    const int shadowDraws = device.drawElementsInstancedCalls;
    CHECK(settled.shadowHeldBuilds >= 1, "the casters are collected into the held lists at least once");
    CHECK(shadowDraws > 0, "and something is drawn from them");

    const int texturesBefore = device.updateTextureCalls;
    for (int i = 0; i < 6; ++i) drawFrame(frame, registry, vp);
    const auto still6 = frame.casterCacheStats();
    CHECK(still6.shadowHeldBuilds == settled.shadowHeldBuilds, "a still scene rebuilds no held casters");
    CHECK(device.updateTextureCalls == texturesBefore, "and uploads no instance record it already holds");
    if (coverOn) {
        CHECK(still6.coverBuilds == settled.coverBuilds, "nor the rain cover's");
        CHECK(still6.coverDraws == settled.coverDraws && still6.coverKept >= settled.coverKept + 6,
              "and the rain cover map drawn before stands: it is not drawn again");
    }
    MaterialRecord changed;
    changed.depthBias = 1;
    context.materials().define(91, changed);
    drawFrame(frame, registry, vp);
    const auto waterChanged = frame.casterCacheStats();
    CHECK(waterChanged.shadowHeldBuilds == still6.shadowHeldBuilds,
          "a material used only by a non-casting mesh does not invalidate shadow lists");
    if (coverOn) CHECK(waterChanged.coverBuilds == still6.coverBuilds + 1,
                       "the rain cover still sees changes to transparent non-casters");
    context.materials().define(92, changed);
    drawFrame(frame, registry, vp);
    CHECK(frame.casterCacheStats().shadowHeldBuilds == waterChanged.shadowHeldBuilds + 1,
          "a caster's material change still invalidates its list");

    for (int i = 0; i < 8; ++i) {
        moveTo(registry, crate, glm::vec3(4.0f - 0.1f * static_cast<f32>(i), 1.0f, -20.0f));
        drawFrame(frame, registry, vp);
    }
    const auto bobbing = frame.casterCacheStats();
    const auto beforeBob = bobbing;
    for (int i = 0; i < 8; ++i) {
        moveTo(registry, crate, glm::vec3(3.0f + 0.1f * static_cast<f32>(i), 1.0f, -20.0f));
        drawFrame(frame, registry, vp);
    }
    const auto bobbed = frame.casterCacheStats();
    CHECK(bobbed.shadowHeldBuilds == beforeBob.shadowHeldBuilds,
          "a caster that moves every frame is collected on its own: the held casters are not rebuilt for it");
    CHECK(bobbed.shadowMoverCollects >= beforeBob.shadowMoverCollects + 8, "and it is collected every frame it moves");
    if (coverOn) {
        CHECK(bobbed.coverBuilds == beforeBob.coverBuilds, "the rain cover holds its casters through it too");
        CHECK(bobbed.coverMoverCollects >= beforeBob.coverMoverCollects + 8, "and collects the mover every frame");
    }

    moveTo(registry, still, glm::vec3(-5.0f, 1.0f, -20.0f));
    drawFrame(frame, registry, vp);
    const auto nudged = frame.casterCacheStats();
    CHECK(nudged.shadowHeldBuilds == bobbed.shadowHeldBuilds + 1, "a held caster moved once rebuilds the held casters");
    if (coverOn) {
        CHECK(nudged.coverBuilds == bobbed.coverBuilds + 1, "and the rain cover's");
        CHECK(nudged.coverDraws == bobbed.coverDraws + 1, "and the rain cover map is drawn again");
    }

    drawFrame(frame, registry, vp);
    const auto calm = frame.casterCacheStats();
    CHECK(calm.shadowHeldBuilds == nudged.shadowHeldBuilds, "and only once");

    registry.patch<ecs::MeshRenderer>(still).castShadows = false;
    drawFrame(frame, registry, vp);
    const auto unlit = frame.casterCacheStats();
    CHECK(unlit.shadowHeldBuilds == calm.shadowHeldBuilds + 1, "a held caster that stops casting rebuilds them");

    place(registry, plants, {{-2.0f, 0.0f, 1.0f}, {0.0f, 0.0f, 1.0f}, {2.0f, 0.0f, 1.0f}});
    drawFrame(frame, registry, vp);
    const auto replanted = frame.casterCacheStats();
    CHECK(replanted.shadowHeldBuilds == unlit.shadowHeldBuilds + 1, "placements written again rebuild them");
    registry.setChangeAudit(true);
    drawFrame(frame, registry, vp);
    CHECK(counter("render.mesh.proxy.stale") == 0.0, "a placement set kept between walks is what its placements derive now");
    CHECK(counter("render.shadow.heldStale") == 0.0, "the held casters are what a fresh collect gathers");
    registry.setChangeAudit(false);
    drawFrame(frame, registry, vp);
    const auto audited = frame.casterCacheStats();

    drawFrame(frame, registry, cameraAt(glm::vec3(0.0f, 8.0f, -1.0f)));
    const auto looked = frame.casterCacheStats();
    CHECK(looked.shadowHeldBuilds == audited.shadowHeldBuilds + 1, "a camera that moves rebuilds them");
    if (coverOn) CHECK(looked.coverBuilds == audited.coverBuilds + 1, "and the rain cover's, past a texel of its grid");

    const glm::mat4 vpSettle = cameraAt(glm::vec3(0.0f, 8.0f, -1.0f));
    for (int i = 0; i < 8; ++i) {
        moveTo(registry, crate, glm::vec3(4.0f - 0.1f * static_cast<f32>(i), 1.0f, -20.0f));
        drawFrame(frame, registry, vpSettle);
    }
    CHECK(counter("render.mesh.castMovers") == 1.0, "the caster that keeps moving is the one mover");
    for (int i = 0; i < 60; ++i) drawFrame(frame, registry, vpSettle);
    CHECK(counter("render.mesh.castMovers") == 1.0, "and it is still one a while after it stopped");
    for (int i = 0; i < 120; ++i) drawFrame(frame, registry, vpSettle);
    CHECK(counter("render.mesh.castMovers") == 0.0, "a mover that stands long enough is a mover no longer");
    const auto rested = frame.casterCacheStats();
    moveTo(registry, crate, glm::vec3(4.0f, 1.0f, -20.0f));
    drawFrame(frame, registry, vpSettle);
    const auto taken = frame.casterCacheStats();
    CHECK(counter("render.mesh.castMovers") == 0.0, "moved once after that, it is not a mover again");
    CHECK(taken.shadowHeldBuilds == rested.shadowHeldBuilds + 1, "it is a held caster: moving it rebuilds the held casters");

    // A skinned mesh is moved by its joints: a walking character. While its joint moves every frame, the held casters stay held
    // and the character is drawn on its own, as a mover.
    const Entity skinned = spawnMesh(registry, box, glm::vec3(-4.0f, 1.0f, -20.0f), glm::vec3(1.0f));
    const Entity joint = registry.create();
    ecs::Transform jointAt;
    jointAt.position = jointAt.worldPosition = glm::vec3(-4.0f, 1.0f, -20.0f);
    registry.emplace<ecs::Transform>(joint, jointAt);
    ecs::MeshSkin skin;
    skin.joints = {joint};
    registry.emplace<ecs::MeshSkin>(skinned, skin);
    drawFrame(frame, registry, vpSettle);
    drawFrame(frame, registry, vpSettle);
    const auto beforeWalk = frame.casterCacheStats();
    for (int i = 0; i < 6; ++i) {
        moveTo(registry, joint, glm::vec3(-4.0f, 1.0f + 0.05f * static_cast<f32>(i + 1), -20.0f));
        drawFrame(frame, registry, vpSettle);
    }
    const auto walked = frame.casterCacheStats();
    CHECK(counter("render.mesh.castMovers") == 1.0, "a skinned mesh whose joints move is a mover");
    CHECK(walked.shadowHeldBuilds <= beforeWalk.shadowHeldBuilds + 1,
          "its joints moving every frame do not draw the held casters again every frame");

    CHECK(coverOn, "the rain cover was asked for, so its checks ran");
    FrameProfiler::get().setEnabled(false);
    frame.shutdown();
    resources.shutdown();
    std::printf(g_failures ? "\n%d check(s) failed\n" : "\nall checks passed\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
