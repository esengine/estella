// The range of sprite layers a light reaches rides in GpuLight::shadowMap.y above the tile count, and the shader unpacks it.
// The contract: zero is every layer, the tile count survives the atlas writing it, a range comes back as its layers.
// reaches() below is the shader's decode, line for line.

#include "esengine/renderer/store/LightStore.hpp"

#include <cmath>
#include <cstdio>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

namespace {

/// What lightReachesLayer() in ShaderHeadersWGSL.cpp answers for a light whose shadowMap.y is `lane` and a sprite on `layer` (-1000 = no layer to test).
bool reaches(f32 lane, i32 layer) {
    const f32 surface = layer == -1000 ? 0.0f : static_cast<f32>(layer) + SPRITE_LAYER_BIAS;
    if (lane < LIGHT_TILE_BITS || surface < 0.5f) return true;
    const f32 range = std::floor(lane / LIGHT_TILE_BITS);
    const f32 lo = std::fmod(range, 256.0f) - 128.0f;
    const f32 hi = 127.0f - std::floor(range / 256.0f);
    const f32 l = surface - SPRITE_LAYER_BIAS;
    return l >= lo && l <= hi;
}

f32 laneOf(i32 layerMin, i32 layerMax, u32 tiles = 0) {
    return LIGHT_TILE_BITS * packLightLayerRange(layerMin, layerMax) + static_cast<f32>(tiles);
}

}  // namespace

int main() {
    // --- zero is every layer: a light nobody gave a range is as it always was
    CHECK(packLightLayerRange(-128, 127) == 0.0f, "the default range packs to zero");
    CHECK(reaches(0.0f, 0) && reaches(0.0f, 127) && reaches(0.0f, -128), "zero reaches every layer");
    CHECK(reaches(laneOf(-128, 127, 5), 7), "a light that owns shadow tiles but has no range still reaches every layer");

    // --- a range reaches the layers in it and no others
    {
        const f32 lane = laneOf(-128, 6);
        CHECK(reaches(lane, 6) && reaches(lane, 0) && reaches(lane, -128), "a lamp up to layer 6 reaches layers 6, 0 and -128");
        CHECK(!reaches(lane, 7) && !reaches(lane, 100), "and not the roof on layer 7, nor anything above it");
    }
    {
        const f32 lane = laneOf(3, 5);
        CHECK(!reaches(lane, 2) && reaches(lane, 3) && reaches(lane, 4) && reaches(lane, 5) && !reaches(lane, 6), "a band of layers 3 to 5 takes those and only those");
    }
    CHECK(reaches(laneOf(0, 0), 0) && !reaches(laneOf(0, 0), 1) && !reaches(laneOf(0, 0), -1), "a single layer is a single layer");

    // --- every layer a sprite can be on round-trips through the lane
    {
        bool ok = true;
        for (i32 l = -128; l <= 127; ++l) {
            if (!reaches(laneOf(l, l), l)) ok = false;
            if (l > -128 && reaches(laneOf(l, l), l - 1)) ok = false;
            if (l < 127 && reaches(laneOf(l, l), l + 1)) ok = false;
        }
        CHECK(ok, "a range of one layer reaches that layer and neither neighbour, for every layer there is");
    }

    // --- a surface with no layer to test is lit by every light
    CHECK(reaches(laneOf(0, 0), -1000), "a mesh, a tilemap or a skeleton carries no layer and is lit by a ranged light as it always was");

    // --- out-of-range authoring is clamped, not wrapped
    CHECK(packLightLayerRange(-9999, 9999) == 0.0f, "a range wider than a byte is every layer, not a wrapped one");
    CHECK(reaches(laneOf(500, 500), 127) && !reaches(laneOf(500, 500), 126), "a range above the top clamps to the top layer");

    // --- the lane stays exact in a float: the biggest packed value is below 2^24
    CHECK(laneOf(127, -128, 7) < 16777216.0f, "the largest lane fits a float exactly");

    // --- the atlas names its tiles without disturbing the range
    {
        LightStore store;
        GpuLight light;
        light.shadowMap.y = LIGHT_TILE_BITS * packLightLayerRange(-128, 6);
        store.addLight(light);
        store.setLightShadowTiles(0, 4, 6);
        const f32 lane = store.data().lights[0].shadowMap.y;
        CHECK(std::fmod(lane, LIGHT_TILE_BITS) == 6.0f, "the tile count is the low bits after the atlas writes it");
        CHECK(store.data().lights[0].shadowMap.x == 4.0f, "and the first tile is as named");
        CHECK(reaches(lane, 6) && !reaches(lane, 7), "and the range the light carried above it is still there");
        store.setLightShadowTiles(0, 0, 0);
        CHECK(std::fmod(store.data().lights[0].shadowMap.y, LIGHT_TILE_BITS) == 0.0f && !reaches(store.data().lights[0].shadowMap.y, 7),
              "a light whose map is taken away keeps its range");
    }

    // --- how much ground bounce a face turned from the sun loses rides with the environment, and goes with the frame
    {
        LightStore store;
        const glm::vec3 sh[9] = {glm::vec3(1.0f)};
        store.setEnvironment(sh, glm::vec4(0.0f), glm::vec3(1.0f), 0.0f);
        CHECK(store.data().envIrradiance[0].w == 0.0f, "an environment loses none of the ground's bounce unless told to");
        store.setEnvironmentGroundShade(0.8f);
        CHECK(store.data().envIrradiance[0].w == 0.8f && store.data().envIrradiance[0].x == 1.0f,
              "told, it rides in the first coefficient's padding and leaves the coefficient as it was");
        store.clear();
        CHECK(store.data().envIrradiance[0].w == 0.0f, "and the next frame starts without it");
    }

    // --- the ground's up and the light from straight below it ride beside the shade, worked out once on the CPU
    {
        // A sky lit from +Y and from +X: the light below +Y is what the old shader worked out from four coefficients.
        glm::vec3 sh[9] = {};
        sh[0] = glm::vec3(4.0f);
        sh[1] = glm::vec3(1.0f);   // N.y
        sh[3] = glm::vec3(0.5f);   // N.x
        sh[6] = glm::vec3(0.2f);
        sh[8] = glm::vec3(0.1f);
        LightStore store;
        store.setEnvironment(sh, glm::vec4(0.0f), glm::vec3(1.0f), 0.0f);
        store.setEnvironmentGroundShade(0.4f);
        const auto& k = store.data().envIrradiance;
        const f32 level = 4.0f * 0.282095f - 1.0f * 0.488603f - 0.2f * 0.315392f - 0.1f * 0.546274f;
        CHECK(k[1].w == 0.0f && k[2].w == 1.0f && k[3].w == 0.0f, "with no up given the ground is level: +Y");
        CHECK(std::abs(k[4].w - level) < 1e-5f && std::abs(k[5].w - level) < 1e-5f && std::abs(k[6].w - level) < 1e-5f,
              "and the light from below is the nine read straight down, as the shader read it before");
        CHECK(k[0].x == 4.0f && k[1].x == 1.0f && k[3].x == 0.5f, "the coefficients themselves are untouched");

        // On a planet's equator up is +X: below is -X, where the +X lobe is subtracted and the +Y one is side on.
        store.setEnvironmentGroundShade(0.4f, glm::vec3(3.0f, 0.0f, 0.0f));
        const f32 side = 4.0f * 0.282095f - 0.5f * 0.488603f + 0.2f * 0.315392f * -1.0f + 0.1f * 0.546274f;
        CHECK(k[1].w == 1.0f && k[2].w == 0.0f && k[3].w == 0.0f, "an up off the pole is carried, made unit length");
        CHECK(std::abs(k[4].w - side) < 1e-5f, "and the light from below is read down that up, not down -Y");

        // A turned environment: its nine are in the frame it was baked in, so below is turned the same way.
        LightStore turned;
        turned.setEnvironment(sh, glm::vec4(0.0f), glm::vec3(1.0f), glm::radians(90.0f));
        turned.setEnvironmentGroundShade(0.4f, glm::vec3(0.0f, 0.0f, -1.0f));
        CHECK(std::abs(turned.data().envIrradiance[4].w - side) < 1e-5f,
              "an environment turned a quarter about +Y reads world +Z below as its own -X, as envDirection() turns it");
    }

    // --- which of the loop's lights can reach a lit quad (lightReachMask2D)
    {
        GpuLight lamp;
        lamp.posDir = glm::vec4(0.0f, 0.0f, 0.0f, 10.0f);
        lamp.color = glm::vec4(1.0f, 1.0f, 1.0f, 1.0f);
        GpuLight away = lamp;
        away.posDir.x = 100.0f;
        GpuLight sun;
        sun.posDir = glm::vec4(0.0f, -1.0f, 1.0f, 0.0f);
        sun.color = glm::vec4(1.0f);
        GpuLight dark = lamp;
        dark.color.a = 0.0f;
        const GpuLight lights[4] = {lamp, away, sun, dark};
        CHECK(lightReachMask2D(lights, 4, {-1.0f, -1.0f}, {1.0f, 1.0f}) == 0b0101u,
              "a quad under a lamp is reached by it and by the sun, not by a lamp across the level nor one of no intensity");
        CHECK(lightReachMask2D(lights, 4, {9.5f, -1.0f}, {12.0f, 1.0f}) == 0b0101u, "a quad whose near edge is inside the radius is reached");
        CHECK(lightReachMask2D(lights, 4, {10.5f, -1.0f}, {12.0f, 1.0f}) == 0b0100u, "one wholly past the radius is not");
        CHECK(lightReachMask2D(lights, 4, {8.0f, 8.0f}, {9.0f, 9.0f}) == 0b0100u,
              "nor one past it on the diagonal, though it is inside the radius along each axis");
        CHECK(lightReachMask2D(lights, 4, {95.0f, -1.0f}, {96.0f, 1.0f}) == 0b0110u, "the far lamp reaches what stands by it");
        CHECK(lightReachMask2D(lights, 2, {-1.0f, -1.0f}, {1.0f, 1.0f}) == 0b0001u, "lights past the count are not asked");

        GpuLight sixteen[MAX_LIGHTS];
        for (GpuLight& l : sixteen) l = lamp;
        CHECK(lightReachMask2D(sixteen, MAX_LIGHTS, {-1.0f, -1.0f}, {1.0f, 1.0f}) == 0x7fffu,
              "fifteen lights have a bit; the sixteenth has none and is always worked out");
    }

    // --- the reach rides beside the layer in one lane, and comes apart whole (the decode is applyLighting2DLayer's, line for line)
    {
        const auto layerOf = [](f32 lane) { const f32 a = std::fabs(lane); return a - std::floor(a * 0.001953125f) * 512.0f; };
        const auto reachOf = [](f32 lane) {
            return lane < 0.0f ? static_cast<u32>(std::floor(std::fabs(lane) * 0.001953125f)) + 32768u : 65535u;
        };
        bool ok = true;
        const u32 masks[] = {0u, 1u, 0x4000u, 0x2aaau, 0x7fffu};
        for (i32 layer = -128; layer <= 127; ++layer) {
            for (u32 mask : masks) {
                const f32 lane = packSpriteLightLane(layer, mask);
                if (!(lane < 0.0f) || layerOf(lane) != static_cast<f32>(layer) + SPRITE_LAYER_BIAS || reachOf(lane) != (mask | 0x8000u)) ok = false;
            }
        }
        CHECK(ok, "every layer with every reach round-trips, and the sixteenth light's bit is always set");
        CHECK(std::fabs(packSpriteLightLane(127, 0x7fffu)) < 16777216.0f, "the largest lane fits a float exactly");
        CHECK(packSpriteLightLane(0, 0xffffu) == packSpriteLightLane(0, 0x7fffu), "a bit past the fifteen is dropped, not carried into the layer");
        const f32 bare = 5.0f + SPRITE_LAYER_BIAS;
        CHECK(layerOf(bare) == bare && reachOf(bare) == 65535u, "a lane that is the bare layer, as it was once written, means every light");
        CHECK(layerOf(0.0f) == 0.0f && reachOf(0.0f) == 65535u, "and a zero lane (a tilemap's) is no layer and every light");
    }

    std::printf("%s\n", g_failures == 0 ? "all passed" : "FAILED");
    return g_failures == 0 ? 0 : 1;
}
