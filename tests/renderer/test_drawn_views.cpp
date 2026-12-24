// What a frame keeps for a camera is told to go when the camera does, once, whichever way it goes: alone, with everything in its
// world, or with the world. No device is needed; what is dropped is tools/tests/camera-state.e2e.mjs's to see.

#include "esengine/renderer/frame/DrawnViews.hpp"

#include <cstdio>
#include <memory>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

int main() {
    DrawnViews views;
    const auto gone = [&views] {
        std::vector<u32> out;
        views.drain([&out](u32 view) { out.push_back(view); });
        return out;
    };

    ecs::Registry registry;
    const Entity main = registry.create(), minimap = registry.create(), crate = registry.create();
    for (int frame = 0; frame < 3; ++frame) {
        views.drawn(registry, main.raw);
        views.drawn(registry, minimap.raw);
        // The host's own view, which is no entity.
        views.drawn(registry, 0xFFFFFFFEu);
    }
    CHECK(gone().empty(), "a camera that is there loses nothing");

    registry.destroy(crate);
    CHECK(gone().empty(), "an entity nobody looks through is no view");
    registry.destroy(minimap);
    CHECK(gone() == std::vector<u32>{minimap.raw}, "a camera that goes takes its view, once however many frames it drew");
    CHECK(gone().empty(), "and is told of once");

    const Entity next = registry.create();
    CHECK(next.raw != minimap.raw, "the entity in its place is another");
    views.drawn(registry, minimap.raw);
    registry.destroy(next);
    CHECK(gone().empty(), "a view whose camera is already gone is not taken up again");

    registry.clear();
    CHECK(gone() == std::vector<u32>{main.raw}, "a cleared world takes all of its views");

    {
        auto level = std::make_unique<ecs::Registry>();
        const Entity eye = level->create();
        views.drawn(*level, eye.raw);
        level.reset();
        CHECK(gone() == std::vector<u32>{eye.raw}, "and so does one that is destroyed");
    }

    if (g_failures) {
        std::printf("%d failure(s)\n", g_failures);
        return 1;
    }
    std::printf("all drawn view checks passed\n");
    return 0;
}
