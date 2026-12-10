// Native MSVC/CTest harness for the texture path cache (ResourceManager).
//
// ResourceManager.cpp against MockGfxDevice — no GL, no engine link. It asserts
// which texture requests avoided an upload, and which are about to cause one.

#include "../renderer/MockGfxDevice.hpp"
#include "esengine/resource/ResourceManager.hpp"

#include <cstdio>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

int main() {
    // --- a revived texture is a hit, an unknown path is a miss ---
    {
        MockGfxDevice d;
        resource::ResourceManager rm;
        rm.init(d);

        const auto handle = rm.registerExternalTexture(resource::ResourceContent::Asset, 7, 4, 4);
        CHECK(handle.isValid(), "an external texture registers");
        rm.registerTextureWithPath(handle, "a.png");

        const auto missing = rm.acquireTextureByPath("nobody.png");
        CHECK(!missing.isValid(), "a path the pool never saw hands back nothing");
        CHECK(rm.getStats().cacheMisses == 1, "and books a miss, because an upload follows it");
        CHECK(rm.getStats().cacheHits == 0, "with no hit to go with it");

        const auto again = rm.acquireTextureByPath("a.png");
        CHECK(again == handle, "a resident path hands back the very same texture");
        CHECK(rm.getStats().cacheHits == 1, "and books the hit — an upload that did not happen");
        CHECK(rm.getStats().cacheMisses == 1, "leaving the miss count where it was");

        rm.shutdown();
    }

    // --- the count is of REQUESTS, so asking twice books twice ---
    {
        MockGfxDevice d;
        resource::ResourceManager rm;
        rm.init(d);

        const auto handle = rm.registerExternalTexture(resource::ResourceContent::Asset, 9, 2, 2);
        rm.registerTextureWithPath(handle, "b.png");
        rm.acquireTextureByPath("b.png");
        rm.acquireTextureByPath("b.png");

        CHECK(rm.getStats().cacheHits == 2, "two requests, two uploads avoided");
        rm.shutdown();
    }

    // --- a replacement takes over the original texture's budget and cache identity ---
    {
        MockGfxDevice d;
        resource::ResourceManager rm;
        rm.init(d);

        const auto makeArray = [&](u32 side, resource::ResourceContent content) {
            TextureSpecification spec;
            spec.width = side;
            spec.height = side;
            spec.layers = 2;
            spec.format = TextureFormat::RGBA8;
            const std::vector<u8> pixels(side * side * spec.layers * 4);
            return rm.createTextureArray(content, spec, pixels);
        };
        const usize smallBytes = 4 * 4 * 2 * 4;
        const usize largeBytes = 8 * 8 * 2 * 4;
        const auto target = makeArray(4, resource::ResourceContent::Composed);
        rm.registerTextureWithPath(target, "layers");

        const auto replace = [&](u32 side, usize bytes) {
            const auto fresh = makeArray(side, resource::ResourceContent::Transient);
            const usize before = rm.getStats().textureBytes;
            CHECK(!rm.adoptTextureContent(target, target) && rm.getStats().textureBytes == before,
                  "failed adoption leaves both charges in place");
            CHECK(rm.adoptTextureContent(target, fresh), "the original handle takes the new array");
            CHECK(rm.getStats().textureBytes == bytes, "the moved array is counted exactly once before donor release");
            rm.releaseTexture(fresh);
            CHECK(rm.getStats().textureBytes == bytes, "releasing the empty donor does not change the charge");
            const auto* texture = rm.getTexture(target);
            CHECK(texture && texture->getWidth() == side, "the original handle has the new dimensions");
        };
        replace(8, largeBytes);
        replace(4, smallBytes);
        replace(8, largeBytes);

        rm.setTextureBudget(smallBytes);
        rm.releaseTexture(target);
        CHECK(!rm.acquireTextureByPath("layers").isValid(), "the large array is evicted when its last reference is released");
        CHECK(rm.getStats().textureBytes == 0, "evicting the resized array returns its whole charge");
        rm.shutdown();
    }

    std::printf(g_failures == 0 ? "\nALL PASS\n" : "\n%d FAILURE(S)\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
