// Native MSVC/CTest harness for Shader (RC5-GfxDevice).
//
// Compiles the CONVERTED Shader.cpp against MockGfxDevice. The fact this links at
// all proves Shader no longer touches GL (it includes no GL headers); the asserts
// confirm it routes create/uniform/reflect/delete through GfxDevice.

#include "MockGfxDevice.hpp"
#include "esengine/renderer/rhi/Shader.hpp"
#include "esengine/renderer/rhi/ShaderClock.hpp"
#include "esengine/renderer/rhi/GfxEnums.hpp"
#include "esengine/renderer/store/EngineTextureUnits.hpp"
#include "esengine/renderer/store/InstanceConstants.hpp"

#include <cstdio>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

int main() {
    {
        struct LazyDevice : MockGfxDevice {
            u32 pending = 0;
            bool backendProgramPending(u32 id) const override { return pending == id; }
            bool backendFinishProgram(u32 id) override {
                pending = 0;
                notifyProgramLinked(id);
                return true;
            }
            bool supportsDeferredLink() const override { return true; }
            bool backendCreateProgram(u32 id, const GfxShaderSource& source, const GfxAttribBinding* binds,
                                      u32 count, std::string* log, GfxShaderStage* stage) override {
                if (source.deferLink && source.linkOnDemand) pending = id;
                return MockGfxDevice::backendCreateProgram(id, source, binds, count, log, stage);
            }
        } device;
        const auto glsl = GfxShaderLanguage::GLSL_ES300;
        auto batch = Shader::createEx(device, "vs", "fs", {}, glsl, false, true);
        CHECK(batch.shader && device.pending != 0 && device.getActiveUniformsCalls == 0,
              "an optional batch program waits for use even when draws are synchronous");
        if (batch.shader) {
            batch.shader->bind();
            batch.shader->bind();
        }
        CHECK(device.pending == 0 && device.getActiveUniformsCalls == 1,
              "binding the optional program completes reflection exactly once");
        auto normal = Shader::createEx(device, "vs", "fs", {}, glsl, false, false);
        CHECK(normal.shader && device.pending == 0 && device.getActiveUniformsCalls == 2,
              "ordinary synchronous programs still link and reflect eagerly");
        MockGfxDevice eager;
        auto fallback = Shader::createEx(eager, "vs", "fs", {}, glsl, false, true);
        CHECK(fallback.shader && eager.getActiveUniformsCalls == 1,
              "devices without deferred links still finish optional programs immediately");
    }

    // --- Whether a program's picture moves by itself ---
    {
        CHECK(readsFrameClock("vec2 uv = v_uv + u_time.x * u_speed;"), "seconds read in GLSL are motion");
        CHECK(readsFrameClock("let t = tc.u_time.x;"), "and in WGSL");
        CHECK(readsFrameClock("drift(u_time, uv)") && readsFrameClock("_e4 = global.u_time[0u];"),
              "a use whose component it cannot rule out counts");
        CHECK(!readsFrameClock("layout(std140) uniform TimeConstants { highp vec4 u_time; };"), "its declaration does not");
        CHECK(!readsFrameClock("struct TimeConstants { u_time : vec4f, u_viewport : vec4f };"), "nor in WGSL");
        CHECK(!readsFrameClock("n = floor(u_time.w * 60.0); ev += u_time.y; c *= exp2(u_time.z); _e4 = u_time[3];"),
              "noise, the frame's length and the exposure are no motion");
        CHECK(!readsFrameClock("// u_time.x is the clock\n/* u_time.x */ float my_u_time = 0.0;"), "nor a comment or a longer name");

        MockGfxDevice device;
        const auto glsl = GfxShaderLanguage::GLSL_ES300;
        auto still = Shader::createEx(device, "vs", "o = u_time.w;", {}, glsl, false, false);
        auto moving = Shader::createEx(device, "p += u_time.x;", "fs", {}, glsl, false, false);
        const u64 made = device.clockReads();  // linking binds a program too
        still.shader->bind();
        CHECK(device.clockReads() == made, "binding a still program counts nothing");
        moving.shader->bind();
        CHECK(device.clockReads() == made + 1, "binding one that moves does");
        PipelineDesc desc;
        desc.program = moving.shader->handle();
        device.setPipeline(device.createPipeline(desc));
        CHECK(device.clockReads() == made + 2, "and so does a pipeline over it");
    }

    // --- A pipeline goes with the program and the layout it names ---
    {
        MockGfxDevice device;
        auto kept = Shader::create(device, "vs", "fs");
        auto dropped = Shader::create(device, "vs", "fs");
        VertexLayoutDesc batch{};
        batch.attributeCount = 1;
        batch.attributes[0] = {0, 2, GfxDataType::Float, false, 0, 0};
        const auto layout = device.createVertexLayout(batch);

        PipelineDesc desc;
        desc.program = dropped->handle();
        const auto first = device.createPipeline(desc);
        desc.depthTest = true;
        const auto second = device.createPipeline(desc);
        desc.program = kept->handle();
        const auto stays = device.createPipeline(desc);
        desc.vertexLayout = layout;
        const auto onLayout = device.createPipeline(desc);
        CHECK(device.liveObjects().pipelines == 4, "four descriptions are four pipelines");

        dropped.reset();
        CHECK(device.liveObjects().pipelines == 2, "a deleted program takes its pipelines with it");
        CHECK(!device.pipelineDesc(first) && !device.pipelineDesc(second), "a handle still held finds nothing");
        CHECK(device.deletedPipelines.size() == 2, "and the backend is told of each");
        CHECK(device.pipelineDesc(stays) != nullptr, "another program's stay");

        device.deleteVertexLayout(layout);
        CHECK(!device.pipelineDesc(onLayout) && device.pipelineDesc(stays), "so does a deleted layout, and only its own");
        desc.vertexLayout = VertexLayoutHandle::Invalid;
        CHECK(device.createPipeline(desc) == stays, "the same description still finds the one there is");
    }

    MockGfxDevice d;

    {
        auto shader = Shader::create(d, "vs", "fs");
        CHECK(shader != nullptr, "Shader::create returns a shader on link success");
        CHECK(d.createProgramCalls == 1, "create routes compile/link through device.createProgram");
        CHECK(shader->isValid(), "shader is valid (programId from device)");
        CHECK(shader->getProgramId() == 1, "programId is the device-returned id");
        CHECK(d.getActiveUniformsCalls == 1, "reflection routes through device.getActiveUniforms");

        CHECK(d.useProgramCalls == 2, "seeding them binds and unbinds the program once");

        shader->bind();
        CHECK(d.useProgramCalls == 3 && d.lastProgram == ShaderHandle{1}, "bind routes through device.useProgram");

        const int callsBefore = d.setUniform1iCalls;
        shader->setUniform("u_tex", 3);
        CHECK(d.setUniform1iCalls == callsBefore + 1, "setUniform(name,int) routes through device.setUniform1i");
        CHECK(d.lastUniform1iVal == 3, "uniform value forwarded");
        shader->setUniform("u_tex", 3);
        CHECK(d.setUniform1iCalls == callsBefore + 1, "the same value set again is not sent to the backend again");
        shader->setUniform("u_tex", 4);
        CHECK(d.setUniform1iCalls == callsBefore + 2 && d.lastUniform1iVal == 4, "a different value is");

        shader->setUniform("u_color", glm::vec4(1, 0, 0, 1));
        CHECK(d.setUniform4fCalls == 1, "setUniform(name,vec4) routes through device.setUniform4f");

        shader->unbind();
        CHECK(d.useProgramCalls == 4 && d.lastProgram == ShaderHandle::Invalid,
              "unbind routes through device.useProgram(Invalid)");

        // shader destructed at scope end -> device.deleteProgram
    }
    CHECK(d.deleteProgramCalls == 1, "destructor routes through device.deleteProgram");

    // Isolate each name so a swapped or missing binding identifies the offending sampler.
    const struct { const char* name; u32 unit; } samplers[] = {
        {SHADOW_MAP_SAMPLER, SHADOW_MAP_TEXTURE_UNIT},
        {ENV_MAP_SAMPLER, ENV_MAP_TEXTURE_UNIT},
        {FRAME_SCREEN_SAMPLER, FRAME_SCREEN_TEXTURE_UNIT},
        {RADIANCE_2D_SAMPLER, RADIANCE_2D_TEXTURE_UNIT},
        {WATER_SUN_SAMPLER, WATER_SUN_TEXTURE_UNIT},
        {LIGHTMAP_SAMPLER, LIGHTMAP_TEXTURE_UNIT},
        {PROBE_GRID_SAMPLER, LIGHTMAP_TEXTURE_UNIT},
        {MORPH_DELTA_SAMPLER, MORPH_DELTA_TEXTURE_UNIT},
        {INSTANCE_DATA_SAMPLER, MESH_INSTANCE_TEXTURE_UNIT},
    };
    for (const auto& sampler : samplers) {
        MockGfxDevice device;
        device.soleActiveUniform = sampler.name;
        auto shader = Shader::create(device, "vs", "fs");
        CHECK(shader && device.setUniform1iCalls == 1
                  && device.lastUniform1iVal == static_cast<i32>(sampler.unit), sampler.name);
    }

    {
        MockGfxDevice device;
        device.activeUniformsAnswer = {
            {"u_albedo", GfxUniformType::Sampler2D, 0, 1},
            {"u_cascades", GfxUniformType::Sampler2DArrayShadow, 0, 2},
            {"u_tint", GfxUniformType::Vec4, 0, 1},
        };
        auto shader = Shader::create(device, "vs", "fs");
        shader->bind();
        CHECK(device.boundSamplerUnits() == 0b1u, "a sampler no one set samples unit 0");
        const int reflections = device.getActiveUniformsCalls;
        CHECK(device.boundSamplerUnits() == 0b1u && device.getActiveUniformsCalls == reflections,
              "the sampled units are worked out once a program");
        shader->setUniform("u_albedo", 3);
        shader->setUniform("u_cascades[0]", 5);
        shader->setUniform("u_cascades[1]", 6);
        CHECK(device.boundSamplerUnits() == ((1u << 3) | (1u << 5) | (1u << 6)),
              "the sampled units are the ones the device was told, every array element, without asking the backend");
        shader->unbind();
        CHECK(device.boundSamplerUnits() == 0xFFFFFFFFu, "no program bound answers every unit");
    }

    // Language capability gate (REARCH_WGSL Phase 1): a source language the
    // backend cannot compile fails fast BEFORE any createProgram call, with a log.
    {
        MockGfxDevice gate;  // wgslSupported = false
        const int callsBefore = gate.createProgramCalls;
        auto rejected = Shader::create(gate, "vs", "fs", GfxShaderLanguage::WGSL);
        CHECK(rejected == nullptr, "unsupported language fails Shader::create");
        CHECK(gate.createProgramCalls == callsBefore, "gate fires before createProgram");

        gate.wgslSupported = true;
        auto accepted = Shader::create(gate, "vs", "fs", GfxShaderLanguage::WGSL);
        CHECK(accepted != nullptr, "capable backend accepts the language");
        CHECK(gate.lastShaderLanguage == GfxShaderLanguage::WGSL,
              "language tag reaches createProgram in the source descriptor");
        CHECK(accepted->language() == GfxShaderLanguage::WGSL, "shader records its source language");
    }

    if (g_failures == 0) {
        std::printf("\nALL SHADER DEVICE TESTS PASSED\n");
        return 0;
    }
    std::printf("\n%d FAILURE(S)\n", g_failures);
    return 1;
}
