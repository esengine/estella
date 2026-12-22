// Native CTest harness for the CPU half of tiled forward lighting: which screen tiles a light's sphere can reach.
//
// What a wrong answer costs is invisible in a passing frame and plain in a failing one — a light that misses a tile it reaches is a
// hard-edged hole in the lighting, and one that marks every tile is a frame that pays for lights nobody sees. So the numbers
// here are pinned: the tile a light sits in, how many a big one covers, that one behind the eye marks them all, that one off the
// screen marks none, and that the bit lands in the word it should.

#include "esengine/renderer/store/LightStore.hpp"
#include "esengine/renderer/store/TiledLights.hpp"

#include <glm/gtc/matrix_transform.hpp>

#include <cmath>
#include <cstdio>
#include <cstring>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

namespace {

constexpr u32 kTiles = TILE_COLUMNS * TILE_ROWS;

u32 tilesWithBit(u32 (*masks)[4], u32 index) {
    u32 n = 0;
    for (u32 t = 0; t < kTiles; ++t) {
        if (masks[t][index >> 5] & (1u << (index & 31u))) ++n;
    }
    return n;
}

bool hasBit(u32 (*masks)[4], u32 tile, u32 index) { return (masks[tile][index >> 5] & (1u << (index & 31u))) != 0; }

/// A camera at the origin looking down -Z, 60 degrees, square picture.
glm::mat4 camera() {
    return glm::perspective(glm::radians(60.0f), 1.0f, 0.1f, 1000.0f);
}

}  // namespace

int main() {
    static u32 masks[kTiles][4];
    const glm::mat4 vp = camera();

    {
        LightStore lights;
        GpuLight point;
        point.color.a = 1.0f;
        lights.addLight(point);
        GpuLight sun;
        sun.posDir = glm::vec4(0.0f, -1.0f, 1.0f, 0.0f);
        lights.addLight(sun);
        CHECK(lights.data().shadowParams.z == 0.0f, "positional and dark lights are not the sun");
        sun.color.a = 1.0f;
        lights.addLight(sun);
        sun.color.a = 2.0f;
        lights.addLight(sun);
        CHECK(lights.data().shadowParams.z == 3.0f, "the first shining directional light owns the sun slot");
        CHECK(lights.primarySunSlot() == 2 && lights.primarySun() == glm::vec4(0, 1, 0, 1),
              "CPU light consumers read the same slot and direction as the shader");
        lights.setShadowTiles(nullptr, nullptr, 0, glm::vec4(0.0f));
        CHECK(lights.data().shadowParams.z == 3.0f, "the sun can light the scene without shadow tiles");
        lights.clear();
        CHECK(lights.primarySunSlot() == -1 && lights.primarySun() == glm::vec4(0),
              "a new frame clears the previous sun slot and direction");
    }

    {
        // Light::bakedDirect: the lights a lightmap holds the direct light of, a bit per loop slot and per tiled light.
        LightStore lights;
        GpuLight point;
        point.color.a = 1.0f;
        point.posDir = glm::vec4(0.0f, 0.0f, 0.0f, 10.0f);
        lights.addLight(point);
        lights.addLight(point, true);
        lights.addLight(point);
        lights.addLight(point, true);
        CHECK(lights.data().bakedLights.x == 0b1010u, "a baked loop light sets its slot's bit, and only its own");
        GpuLight lamp = point;
        lamp.posDir = glm::vec4(0.0f, 0.0f, 0.0f, 1.0f);
        lamp.shadow.z = -10.0f;
        for (u32 i = 0; i < 40; ++i) lights.addTiledLight(lamp, i == 1 || i == 33);
        CHECK(lights.data().bakedLights.y == 0b10u && lights.data().bakedLights.z == 0b10u && lights.data().bakedLights.w == 0u,
              "a baked tiled light sets its bit in the word for its index");
        lights.clear();
        CHECK(lights.data().bakedLights == glm::uvec4(0u), "a new frame starts with no light baked");
    }

    {
        LightStore lights;
        glm::mat4 matrices[2]{glm::mat4(1.0f), glm::mat4(1.0f)};
        matrices[0][0].x = 3.0f;
        matrices[0][1].x = 4.0f;
        matrices[0][2].z = 2.0f;
        matrices[1][2].w = -1.0f;
        const glm::vec4 tiles[2]{{0.0f, 0.0f, 0.25f, 0.0f}, {0.25f, 0.0f, 0.125f, 0.0f}};
        lights.setShadowTiles(matrices, tiles, 2, {1.0f, 1.0f / 1024.0f, 0.0f, 0.0f});
        CHECK(lights.data().shadowProjection[0] == glm::vec4(1280.0f, 2.0f, 0.0f, 0.0f),
              "the cascade's texel scale uses its own atlas tile and matrix");
        CHECK(lights.data().shadowProjection[1] == glm::vec4(128.0f, 1.0f, 1.0f, 0.0f),
              "the perspective tile keeps its own depth scale and eye flag");
        const f32 phases[] = {16777216.0f, 123.0f};
        lights.setShadowTiles(matrices, tiles, 2, {1.0f, 1.0f / 1024.0f, 0.0f, 0.0f}, phases);
        CHECK(lights.data().shadowProjection[0].z == -phases[0] && lights.data().shadowProjection[1].z == 1.0f,
              "even the largest packed snap offset stays distinct from the perspective flag");
        GpuLight sun{};
        sun.posDir = {0, -1, 1, 0};
        sun.color = {1, 1, 1, 1};
        lights.addLight(sun);
        lights.setLightShadowTiles(0, 0, 1, true);
        CHECK(lights.data().shadowProjection[0].w == 12.0f && lights.data().shadowProjection[1].w == 0.0f,
              "the last cascade retains the fade to open light and unrelated maps stay unfaded");
        matrices[1] = glm::mat4(1.0f);
        lights.setShadowTiles(matrices, tiles, 2, {1.0f, 1.0f / 1024.0f, 0.0f, 0.0f});
        lights.setLightShadowTiles(0, 0, 2, true);
        CHECK(std::abs(lights.data().shadowProjection[0].w - 46.08f) < 0.001f && lights.data().shadowProjection[1].w == 12.0f,
              "a large resolution gap caps blending at 18 percent of the fine tile");
        matrices[0] = glm::mat4(1.0f);
        lights.setShadowTiles(matrices, tiles, 2, {1.0f, 1.0f / 1024.0f, 0.0f, 0.0f});
        lights.setLightShadowTiles(0, 0, 2, true);
        CHECK(lights.data().shadowProjection[0].w == 16.0f,
              "a two to one resolution change spans eight texels of the coarser map");
        lights.setShadowTiles(nullptr, nullptr, 0, glm::vec4(0.0f));
        CHECK(lights.data().shadowProjection[0] == glm::vec4(0.0f) && lights.data().shadowProjection[1] == glm::vec4(0.0f),
              "clearing tiles also clears their projection terms and fade widths");
    }

    // --- a small light straight ahead lights the tile at the centre, and only the tiles around it
    {
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(vp, glm::vec3(0.0f, 0.0f, -50.0f), 1.0f, 0, masks);
        const u32 centreX = TILE_COLUMNS / 2, centreY = TILE_ROWS / 2;
        CHECK(hasBit(masks, centreY * TILE_COLUMNS + centreX, 0) || hasBit(masks, (centreY - 1) * TILE_COLUMNS + centreX - 1, 0),
              "a light straight ahead marks a tile at the middle of the picture");
        CHECK(tilesWithBit(masks, 0) <= 4, "and, being small and far, no more than four tiles");
        CHECK(!hasBit(masks, 0, 0) && !hasBit(masks, kTiles - 1, 0), "none of the corners");
    }

    // --- a light's bit lands in its own word
    {
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(vp, glm::vec3(0.0f, 0.0f, -50.0f), 1.0f, 70, masks);
        bool wordOk = true;
        for (u32 t = 0; t < kTiles; ++t) {
            if (masks[t][0] != 0 || masks[t][1] != 0 || masks[t][3] != 0) wordOk = false;
        }
        CHECK(wordOk && tilesWithBit(masks, 70) > 0, "light 70 sets bit 6 of word 2 and nothing in the other words");
    }

    // --- a big light covers a lot of the picture, and a bigger one all of it
    {
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(vp, glm::vec3(0.0f, 0.0f, -30.0f), 9.0f, 0, masks);
        const u32 wide = tilesWithBit(masks, 0);
        CHECK(wide > kTiles / 4 && wide < kTiles, "a light that spans much of the picture marks much of it, not all");
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(vp, glm::vec3(0.0f, 0.0f, -20.0f), 200.0f, 0, masks);
        CHECK(tilesWithBit(masks, 0) == kTiles, "a light that covers the whole picture marks every tile");
    }

    // --- off the screen: none; behind or around the eye: all
    {
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(vp, glm::vec3(500.0f, 0.0f, -50.0f), 1.0f, 0, masks);
        CHECK(tilesWithBit(masks, 0) == 0, "a light far to the side of the view marks no tile");
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(vp, glm::vec3(0.0f, 0.0f, 20.0f), 1.0f, 0, masks);
        CHECK(tilesWithBit(masks, 0) == kTiles, "a light behind the camera marks every tile, since where it lands is not known");
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(vp, glm::vec3(0.0f, 0.0f, 0.0f), 5.0f, 0, masks);
        CHECK(tilesWithBit(masks, 0) == kTiles, "and so does one that straddles the camera plane");
    }

    // --- the grid is in normalized device coordinates: the bottom-left of the picture is tile 0, y up
    {
        std::memset(masks, 0, sizeof(masks));
        // Down and to the left of the centre.
        markLightTiles(vp, glm::vec3(-20.0f, -20.0f, -50.0f), 1.0f, 0, masks);
        bool lowLeft = false;
        for (u32 y = 0; y < TILE_ROWS / 2; ++y) {
            for (u32 x = 0; x < TILE_COLUMNS / 2; ++x) lowLeft |= hasBit(masks, y * TILE_COLUMNS + x, 0);
        }
        CHECK(lowLeft && tilesWithBit(masks, 0) > 0, "a light below and left of the centre marks a tile in the first rows and columns");
        bool upper = false;
        for (u32 y = TILE_ROWS / 2; y < TILE_ROWS; ++y) {
            for (u32 x = 0; x < TILE_COLUMNS; ++x) upper |= hasBit(masks, y * TILE_COLUMNS + x, 0);
        }
        CHECK(!upper, "and none in the upper half: rows count up from the bottom");
    }

    // --- an orthographic camera (every 2D game) maps the same way
    {
        std::memset(masks, 0, sizeof(masks));
        const glm::mat4 ortho = glm::ortho(-100.0f, 100.0f, -100.0f, 100.0f, -10.0f, 10.0f);
        markLightTiles(ortho, glm::vec3(0.0f, 0.0f, 0.0f), 5.0f, 3, masks);
        const u32 n = tilesWithBit(masks, 3);
        CHECK(n >= 1 && n <= 4, "an orthographic light at the centre marks the tiles at the centre");
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(ortho, glm::vec3(0.0f, 0.0f, 0.0f), 500.0f, 3, masks);
        CHECK(tilesWithBit(masks, 3) == kTiles, "and one bigger than the view marks them all");
    }

    // --- far from the render origin the projection rounds by more than a tile, so the light reaches every tile
    {
        const f32 far = 536870912.0f;  // 2^29: a float translation of this view is off by half the picture
        const glm::mat4 distant = glm::ortho(-48.0f, 48.0f, -48.0f, 48.0f, -1000.0f, 1000.0f)
            * glm::translate(glm::mat4(1.0f), glm::vec3(-far, 0.0f, 0.0f));
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(distant, glm::vec3(far, 0.0f, 0.0f), 20.0f, 3, masks);
        CHECK(tilesWithBit(masks, 3) == kTiles, "a light whose projection rounds by more than a tile marks them all");
        const glm::mat4 near = glm::ortho(-48.0f, 48.0f, -48.0f, 48.0f, -1000.0f, 1000.0f)
            * glm::translate(glm::mat4(1.0f), glm::vec3(-4096.0f, 0.0f, 0.0f));
        std::memset(masks, 0, sizeof(masks));
        markLightTiles(near, glm::vec3(4096.0f, 0.0f, 0.0f), 20.0f, 3, masks);
        CHECK(tilesWithBit(masks, 3) < kTiles, "and one a render origin keeps near still marks only its own");
    }

    // --- the store carries what the tiles name, up to its cap, across view changes
    {
        LightStore store;
        store.clear();
        GpuLight light;
        light.posDir = glm::vec4(0.0f, 0.0f, 0.0f, 1.0f);
        light.shadow.z = -50.0f;
        light.color = glm::vec4(1.0f, 0.0f, 0.0f, 2.0f);
        for (u32 i = 0; i < MAX_TILED_LIGHTS; ++i) {
            if (!store.addTiledLight(light)) { CHECK(false, "a tiled light was refused under the cap"); break; }
        }
        CHECK(store.tiledCount() == MAX_TILED_LIGHTS && store.data().tileInfo.x == static_cast<f32>(MAX_TILED_LIGHTS),
              "the store holds a full set of tiled lights and says how many");
        CHECK(!store.addTiledLight(light), "and refuses the next");
        store.setTiledView(vp);
        const auto& centre = store.data().tileMask[(TILE_ROWS / 2) * TILE_COLUMNS + TILE_COLUMNS / 2];
        CHECK(centre.x == 0xffffffffu && centre.y == 0xffffffffu && centre.z == 0xffffffffu && centre.w == 0,
              "marking retains all ninety-six light indices across the three mask words");
        const u32 slice = store.slicingOf(vp).slice(50.0f, TILE_SLICES);
        CHECK((store.data().tileSlice[slice].x & store.data().tileSlice[slice].y & store.data().tileSlice[slice].z) == 0xffffffffu,
              "and so does the slice of depth they stand in");
        CHECK(store.data().tileInfo.x == static_cast<f32>(MAX_TILED_LIGHTS), "another view keeps the full light count");
        store.clear();
        store.setTiledView(vp);
        CHECK(store.tiledCount() == 0 && store.data().tileInfo.x == 0.0f, "a new frame starts with none");
        bool empty = true;
        for (const auto& mask : store.data().tileMask) empty &= mask == glm::uvec4(0u);
        CHECK(empty, "an empty view cannot retain the previous frame's light masks");
    }

    // --- reflected coordinates replace the source grid, which can be restored for the source camera and its post-processing
    {
        LightStore store;
        const glm::mat4 source = glm::ortho(-10.0f, 10.0f, -10.0f, 10.0f, 0.1f, 100.0f);
        const glm::mat4 reflected = source * glm::scale(glm::mat4(1.0f), glm::vec3(-1.0f, 1.0f, 1.0f));
        GpuLight point;
        point.posDir = {-5.0f, -5.0f, 0.0f, 0.25f};
        point.shadow.z = -50.0f;
        point.color = {1.0f, 0.0f, 0.0f, 2.0f};
        GpuLight spot = point;
        spot.posDir = {5.0f, 5.0f, 2.0f, 0.25f};
        spot.spot = {0.0f, 0.0f, 0.9f, 0.5f};
        CHECK(store.addTiledLight(point) && store.addTiledLight(spot), "point and spot share the view grid");
        store.markLights(source);
        const LightConstants original = store.data();
        CHECK((original.tileMask[2 * TILE_COLUMNS + 3].x & 1u) != 0, "the point starts in the lower-left source tiles");
        CHECK((original.tileMask[8 * TILE_COLUMNS + 11].x & 2u) != 0, "the spot starts in the upper-right source tiles");
        store.setTiledView(reflected);
        CHECK((store.data().tileMask[2 * TILE_COLUMNS + 12].x & 1u) != 0, "the point reaches the lower-right reflected tiles");
        CHECK((store.data().tileMask[9 * TILE_COLUMNS + 4].x & 2u) != 0, "the spot reaches the upper-left reflected tiles");
        CHECK((store.data().tileMask[2 * TILE_COLUMNS + 3].x & 1u) == 0, "source tiles are cleared rather than accumulated");
        CHECK(std::memcmp(original.tiledLights, store.data().tiledLights, sizeof(original.tiledLights)) == 0,
              "view changes preserve positions, radii, colours and spot parameters");
        store.setTiledView(source);
        CHECK(std::memcmp(original.tileMask, store.data().tileMask, sizeof(original.tileMask)) == 0,
              "restoring the source view recovers its exact tile masks");
    }

    // --- the loop's own sixteen are marked per tile too, in the fourth word, for the flat lit surfaces
    {
        LightStore store;
        store.clear();
        const glm::mat4 source = glm::ortho(-10.0f, 10.0f, -10.0f, 10.0f, 0.1f, 100.0f);
        const glm::mat4 reflected = source * glm::scale(glm::mat4(1.0f), glm::vec3(-1.0f, 1.0f, 1.0f));
        GpuLight lamp;
        lamp.posDir = {-5.0f, -5.0f, 0.0f, 0.25f};
        lamp.color = {1.0f, 0.0f, 0.0f, 2.0f};
        GpuLight sun;
        sun.posDir = {0.0f, -1.0f, 1.0f, 0.0f};
        sun.color = {1.0f, 1.0f, 1.0f, 1.0f};
        store.addLight(lamp);
        store.addLight(sun);
        CHECK(store.data().tileInfo.w == 0.0f, "until the loop's lights are marked the block says the word is not there");
        store.markLights(source);
        const LightConstants marked = store.data();
        CHECK(marked.tileInfo.w == 7.0f,
              "both halves of the loop mask can exclude a light, with no tiled light in the frame");
        CHECK((marked.tileMask[2 * TILE_COLUMNS + 3].w & 1u) != 0, "the lamp is marked in the lower-left tiles it stands in");
        CHECK((marked.tileMask[8 * TILE_COLUMNS + 11].w & 1u) == 0, "and not across the picture");
        u32 lampTiles = 0;
        bool sunEverywhere = true, othersUntouched = true;
        for (const auto& mask : marked.tileMask) {
            lampTiles += mask.w & 1u;
            sunEverywhere &= (mask.w & 2u) != 0;
            othersUntouched &= mask.x == 0u && mask.y == 0u && mask.z == 0u && ((mask.w & 0xFFFFu) >> 2) == 0u
                            && (mask.w >> 18) == 0u;
        }
        CHECK(lampTiles > 0 && lampTiles <= 4, "a lamp a quarter of a unit wide is in the few tiles round it");
        CHECK(sunEverywhere, "a directional light is marked in every tile");
        CHECK(othersUntouched, "the tiled lights' three words and the unused bits stay clear");
        CHECK(store.loopTileBits() == lampTiles + kTiles, "and the count of pairs left set is what a gate reads");

        store.setTiledView(reflected);
        CHECK((store.data().tileMask[2 * TILE_COLUMNS + 12].w & 1u) != 0 && (store.data().tileMask[2 * TILE_COLUMNS + 3].w & 1u) == 0,
              "another view moves the lamp's tiles with it");
        store.setTiledView(source);
        CHECK(std::memcmp(marked.tileMask, store.data().tileMask, sizeof(marked.tileMask)) == 0, "and the source view brings them back");

        // A view that lets depth into the picture's x and y cannot say which tile a flat surface's pixel is lit in.
        store.markLights(glm::perspective(glm::radians(60.0f), 1.0f, 0.1f, 100.0f)
                             * glm::lookAt(glm::vec3(0.0f, 0.0f, 20.0f), glm::vec3(0.0f), glm::vec3(0.0f, 1.0f, 0.0f)));
        bool all = true;
        for (const auto& mask : store.data().tileMask) all &= (mask.w & 3u) == 3u;
        CHECK(all && store.loopTileBits() == 2 * kTiles, "through a perspective camera every light is marked everywhere: nothing is skipped");
        CHECK(store.data().tileInfo.w == 2.0f, "only the 3D mask is useful through a perspective view");
        store.setTiledView(reflected);
        CHECK(store.data().tileInfo.w == 7.0f, "the reflected flat view makes the 2D mask useful again");

        // The upper half is the same question for a 3D surface, which measures a light in space: a perspective view is as good as
        // any, and the view it was marked through goes with the masks.
        {
            const glm::mat4 eye = glm::perspective(glm::radians(60.0f), 1.0f, 0.1f, 100.0f)
                                * glm::lookAt(glm::vec3(0.0f, 0.0f, 20.0f), glm::vec3(0.0f), glm::vec3(0.0f, 1.0f, 0.0f));
            LightStore room;
            room.clear();
            GpuLight near = lamp;  // a lamp of radius one, down and left of what the eye looks at
            near.posDir = {-6.0f, -6.0f, 0.0f, 1.0f};
            near.shadow.z = 0.0f;
            GpuLight behind = lamp;  // one behind the eye: where it lands on the picture is not known
            behind.posDir = {0.0f, 0.0f, 0.0f, 1.0f};
            behind.shadow.z = 30.0f;
            GpuLight dark = lamp;  // a slot that lights nothing
            dark.color.a = 0.0f;
            room.addLight(near);
            room.addLight(sun);
            room.addLight(behind);
            room.addLight(dark);
            room.markLights(eye);
            const LightConstants& d = room.data();
            CHECK(d.tileView == eye, "the masks carry the view they were marked through");
            u32 nearTiles = 0;
            bool sunAll = true, behindAll = true, darkNone = true, flatAll = true;
            for (const auto& mask : d.tileMask) {
                nearTiles += (mask.w >> 16) & 1u;
                sunAll &= ((mask.w >> 17) & 1u) != 0;
                behindAll &= ((mask.w >> 18) & 1u) != 0;
                darkNone &= ((mask.w >> 19) & 1u) == 0;
                flatAll &= (mask.w & 0xFu) == 0xFu;
            }
            CHECK(nearTiles > 0 && nearTiles < kTiles / 8, "a lamp in space is marked on the few tiles its sphere covers");
            const glm::vec4 clip = eye * glm::vec4(-6.0f, -6.0f, 0.0f, 1.0f);
            const glm::vec2 ndc = glm::vec2(clip) / clip.w;
            const u32 tx = static_cast<u32>(std::floor((ndc.x * 0.5f + 0.5f) * TILE_COLUMNS));
            const u32 ty = static_cast<u32>(std::floor((ndc.y * 0.5f + 0.5f) * TILE_ROWS));
            CHECK(((d.tileMask[ty * TILE_COLUMNS + tx].w >> 16) & 1u) != 0, "including the tile its centre lands in");
            CHECK(((d.tileMask[(TILE_ROWS - 1) * TILE_COLUMNS + TILE_COLUMNS - 1].w >> 16) & 1u) == 0, "and not the far corner");
            CHECK(sunAll, "a directional light reaches every tile in space too");
            CHECK(behindAll, "a lamp behind the eye is marked everywhere, since where it lands is not known");
            CHECK(darkNone, "a dark slot is marked nowhere");
            CHECK(flatAll, "while a flat surface, through this view, still skips nothing");
            CHECK(room.loopTileBits3D() == nearTiles + 2 * kTiles, "and the count of the 3D pairs set is what a gate reads");
        }

        store.clear();
        CHECK(store.data().tileInfo.w == 0.0f && store.loopTileBits() == 0, "a new frame starts unmarked");
        store.addLight(sun);
        store.markLights(source);
        CHECK(store.data().tileInfo.w == 4.0f && store.loopTileBits3D() == kTiles,
              "a sun reaches every tile and needs no mask lookup");
        store.setTiledView(reflected);
        CHECK(store.data().tileInfo.w == 4.0f && store.data().tileView == reflected,
              "the view can still be changed when neither half excludes a light");
    }

    // --- Where a light is in depth: what tiles alone cannot tell apart, a street seen along its length.
    {
        const glm::mat4 eye = glm::perspective(glm::radians(60.0f), 16.0f / 9.0f, 0.1f, 1000.0f);
        LightStore street;
        const auto lamp = [](f32 depth) {
            GpuLight light;
            light.posDir = glm::vec4(0.0f, 0.0f, 0.0f, 4.0f);
            light.shadow.z = -depth;
            light.color = glm::vec4(1.0f);
            return light;
        };
        const f32 depths[] = {8.0f, 40.0f, 200.0f, 800.0f};
        for (const f32 depth : depths) street.addTiledLight(lamp(depth));
        street.addLight(lamp(40.0f));
        street.markLights(eye);
        const LightConstants& d = street.data();
        const LightSlicing slicing = street.slicingOf(eye);
        CHECK(d.tileInfo.y == slicing.scale && d.tileInfo.z == slicing.bias && !slicing.linear, "the block carries the slicing it was marked with");
        // The shader's own sum, from the block's numbers alone.
        const auto sliceAt = [&](f32 depth) {
            const f32 at = std::log2(std::max(depth, 1e-6f)) * d.tileInfo.y + d.tileInfo.z;
            return static_cast<u32>(std::clamp(std::floor(1.0f + static_cast<f32>(TILE_SLICES - 1) * at), 0.0f, static_cast<f32>(TILE_SLICES - 1)));
        };
        const auto lampsAt = [&](f32 depth) {
            const u32 tile = (TILE_ROWS / 2) * TILE_COLUMNS + TILE_COLUMNS / 2;
            return d.tileMask[tile] & d.tileSlice[sliceAt(depth)];
        };
        CHECK((d.tileMask[(TILE_ROWS / 2) * TILE_COLUMNS + TILE_COLUMNS / 2].x & 0xFu) == 0xFu, "every lamp down the street is in the middle tile");
        CHECK((lampsAt(8.0f).x & 0xCu) == 0u && (lampsAt(8.0f).x & 1u) != 0u, "a wall by the first lamp works out neither of the far two");
        CHECK((lampsAt(800.0f).x & 0x3u) == 0u && (lampsAt(800.0f).x & 8u) != 0u, "and the far end neither of the near two");
        CHECK((lampsAt(40.0f).w >> 16) == 1u && (lampsAt(800.0f).w >> 16) == 0u, "the loop's lights are told apart the same way");
        bool held = true;
        for (u32 i = 0; i < 4; ++i) {
            for (f32 at = -4.0f; at <= 4.0f; at += 0.25f) held &= (lampsAt(depths[i] + at).x & (1u << i)) != 0u;
        }
        CHECK(held, "no depth a lamp reaches is without it");
        CHECK(street.cellBits() < street.data().tileInfo.x * kTiles && street.cellBits() > 0, "the triples left are counted");

        LightStore side;
        side.addTiledLight(lamp(-20.0f));
        side.markLights(eye);
        u32 bits = 0;
        for (const auto& slice : side.data().tileSlice) bits += slice.x;
        CHECK(bits == 0, "a lamp behind the eye is in no slice");
    }

    // --- A parallel view has no eye to measure from: its slices are the picture's own depth, cut evenly.
    {
        const glm::mat4 top = glm::ortho(-50.0f, 50.0f, -50.0f, 50.0f, 0.0f, 100.0f);
        LightStore floors;
        GpuLight light;
        light.posDir = glm::vec4(0.0f, 0.0f, 0.0f, 2.0f);
        light.color = glm::vec4(1.0f);
        for (const f32 depth : {5.0f, 95.0f}) {
            light.shadow.z = -depth;
            floors.addTiledLight(light);
        }
        floors.markLights(top);
        const LightSlicing slicing = floors.slicingOf(top);
        const auto at = [&](f32 depth) { return floors.data().tileSlice[slicing.slice((top * glm::vec4(0, 0, -depth, 1)).z, TILE_SLICES)].x; };
        CHECK(slicing.linear && at(5.0f) == 1u && at(95.0f) == 2u && at(50.0f) == 0u, "two floors' lamps are apart, and the storey between has neither");
        LightStore plane;
        light.shadow.z = 0.0f;
        light.posDir.w = 1e-6f;
        plane.addTiledLight(light);
        plane.markLights(glm::ortho(-50.0f, 50.0f, -50.0f, 50.0f, -100000.0f, 100000.0f));
        CHECK(plane.data().tileInfo.y <= 1000.0f, "a span thinner than a float can divide is not divided");
    }

    // --- A spot reaches its cone, not its sphere.
    {
        const glm::vec3 at(1.0f, 2.0f, 3.0f), down(0.0f, -1.0f, 0.0f);
        for (const f32 degrees : {5.0f, 30.0f, 44.0f, 46.0f, 70.0f, 89.0f, 120.0f}) {
            const f32 half = glm::radians(degrees);
            const LightSphere sphere = coneSphere(at, down, 10.0f, std::cos(half));
            bool holds = sphere.radius <= 10.0001f;
            for (f32 angle = 0.0f; angle <= half; angle += half / 16.0f) {
                for (f32 turn = 0.0f; turn < 6.3f; turn += 0.4f) {
                    const glm::vec3 ray(std::sin(angle) * std::cos(turn), -std::cos(angle), std::sin(angle) * std::sin(turn));
                    for (const f32 far : {0.0f, 5.0f, 10.0f}) holds &= glm::length(at + ray * far - sphere.centre) <= sphere.radius * 1.0001f;
                }
            }
            CHECK(holds, "the sphere round a cone holds all of it, and is no bigger than the light's");
        }
        CHECK(coneSphere(at, down, 10.0f, std::cos(glm::radians(20.0f))).radius < 5.5f, "a street lamp's is about half as wide");
        GpuLight spot;
        spot.posDir = glm::vec4(0.0f, 0.0f, 2.0f, 10.0f);
        spot.spot = glm::vec4(0.0f, -1.0f, std::cos(0.3f), std::cos(0.35f));
        const LightSphere reach = lightSphere(spot);
        CHECK(reach.centre.y < -4.0f && reach.radius < 6.0f, "a packed spot is measured down its aim");
        spot.spot = glm::vec4(0.0f);
        CHECK(lightSphere(spot).radius >= 10.0f, "and one that aims nowhere by its whole sphere");
    }

    // --- What a frame that cannot carry every lamp keeps: those the view would miss.
    {
        const glm::mat4 eye = glm::perspective(glm::radians(60.0f), 1.0f, 0.1f, 1000.0f);
        const auto worth = [&](const glm::vec3& at, f32 strength) { return lightImportance(eye, {at, 5.0f}, strength); };
        CHECK(worth({0, 0, 50}, 100.0f) == 0.0f && worth({200, 0, -50}, 100.0f) == 0.0f, "a lamp the view does not see is worth nothing, however bright");
        CHECK(worth({0, 0, -20}, 1.0f) > worth({0, 0, -200}, 10.0f), "a near lamp is worth more than a brighter one far off");
        CHECK(worth({0, 0, -20}, 2.0f) > worth({0, 0, -20}, 1.0f), "of two in one place the brighter");
        CHECK(sphereInView(eye, {{0, 0, 3}, 5.0f}), "one that reaches past the eye is seen");
        const glm::mat4 flat = glm::ortho(-10.0f, 10.0f, -10.0f, 10.0f, -100.0f, 100.0f);
        CHECK(lightImportance(flat, {{0, 0, 500}, 5.0f}, 3.0f) == 3.0f && lightImportance(flat, {{16, 0, 0}, 5.0f}, 3.0f) == 0.0f,
              "a flat game's lamps are kept by brightness among those over the picture");
    }

    // --- With a kernel to sort them the store carries a thousand, and leaves the block's tiled words to the loop.
    {
        LightStore store;
        store.useGrid(true);
        GpuLight light;
        light.posDir = glm::vec4(0.0f, 0.0f, 0.0f, 1.0f);
        light.shadow.z = -50.0f;
        light.color = glm::vec4(1.0f);
        u32 taken = 0;
        for (u32 i = 0; i < MAX_GRID_LIGHTS + 5; ++i) taken += store.addTiledLight(light, i == 200) ? 1u : 0u;
        CHECK(taken == MAX_GRID_LIGHTS && store.gridLights().size() == MAX_GRID_LIGHTS, "a grid holds the lights its summary word can name");
        CHECK(store.gridBaked()[6] == (1u << 8), "a baked one is marked by its own bit");
        store.markLights(vp);
        bool clear = true;
        for (const auto& mask : store.data().tileMask) clear &= mask.x == 0u && mask.y == 0u && mask.z == 0u;
        CHECK(clear && store.data().tileInfo.x == static_cast<f32>(MAX_GRID_LIGHTS), "the block says how many and marks none of them");
        store.setTiledLightShadow2DChannel(300, 2);
        CHECK(store.tiledLight(300).shadowMap.w == 2.0f, "a shadow channel lands on the light it was given to");
        store.clear();
        store.addTiledLight(light);
        CHECK(store.gridLights().size() == 1 && store.gridBaked()[6] == 0u, "a new frame starts with none, and none baked");
        store.useGrid(false);
        CHECK(store.tiledCapacity() == MAX_TILED_LIGHTS, "a device without kernels has the block's ninety-six");
    }

    // --- Which draws no light reaches ---
    {
        LightStore store;
        const glm::vec3 here(0.0f), half(1.0f);
        CHECK(!store.reachesBox(here, half, false), "no light reaches anything in a frame without one");
        GpuLight lamp;
        lamp.posDir = glm::vec4(6.0f, 0.0f, 0.0f, 4.0f);
        lamp.color = glm::vec4(1.0f);
        lamp.shadow.z = 0.0f;
        store.addLight(lamp);
        CHECK(!store.reachesBox(here, half, false), "a lamp whose sphere ends short of the box does not");
        CHECK(store.reachesBox(glm::vec3(1.5f, 0.0f, 0.0f), half, false), "one that touches it does");
        CHECK(!store.reachesBox(glm::vec3(6.0f, 0.0f, 9.0f), half, false), "its height counts: far above the box is far");
        CHECK(store.reachesBox(glm::vec3(std::nanf("")), half, false), "a box that is not a number is taken as reached");
        GpuLight sun;
        sun.posDir = glm::vec4(0.0f, -1.0f, 1.0f, 0.0f);
        sun.color = glm::vec4(1.0f);
        store.addLight(sun, /*baked=*/true);
        CHECK(store.reachesBox(here, half, false), "a sun reaches every box");
        CHECK(!store.reachesBox(here, half, true), "but not a surface whose lightmap holds it");
        CHECK(store.reachesBox(glm::vec3(1.5f, 0.0f, 0.0f), half, true), "which a lamp the bake does not hold still reaches");
        store.clear();
        sun.color.a = 0.0f;
        store.addLight(sun);
        CHECK(!store.reachesBox(here, half, false), "a light turned down to nothing reaches nothing");
    }

    CHECK(sizeof(LightConstants) <= 16384, "the whole block fits the 16 KB a uniform block is guaranteed");

    std::printf(g_failures == 0 ? "\nALL PASS\n" : "\n%d FAILURE(S)\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
