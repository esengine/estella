// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// A set of placements thinned over the end of its draw distance: none gone before it, fewer the further, none left at the end.
#include "esengine/renderer/plugins/PlacementFade.hpp"

#include <cmath>
#include <cstdio>
#include <cstdlib>

using esengine::f32;
using esengine::u32;
using namespace esengine::placement_fade;

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #cond); ++failures; } } while (0)

static f32 keptShare(f32 fadeShare, f32 drawDistance, f32 distance) {
    const u32 count = 20000;
    u32 kept = 0;
    for (u32 i = 0; i < count; ++i) if (!placementFadedOut(fadeShare, drawDistance, distance, i)) ++kept;
    return static_cast<f32>(kept) / static_cast<f32>(count);
}

int main() {
    // Off, as every set was before: all drawn to the end.
    CHECK(keptShare(0.0f, 7000.0f, 6990.0f) == 1.0f);
    // Before the stretch it thins over, all of them.
    CHECK(keptShare(0.3f, 7000.0f, 4800.0f) == 1.0f);
    // Over it, as many as the share of it still ahead: a half halfway, a tenth a tenth from the end.
    CHECK(std::fabs(keptShare(0.3f, 7000.0f, 5950.0f) - 0.5f) < 0.02f);
    CHECK(std::fabs(keptShare(0.3f, 7000.0f, 6790.0f) - 0.1f) < 0.02f);
    // None at the draw distance.
    CHECK(keptShare(0.3f, 7000.0f, 7000.0f) == 0.0f);
    // One placement goes at one distance and stays gone further out, so walking back and forth does not flicker it.
    for (u32 i = 0; i < 500; ++i) {
        bool gone = false;
        for (f32 d = 4900.0f; d <= 7000.0f; d += 25.0f) {
            const bool out = placementFadedOut(0.3f, 7000.0f, d, i);
            CHECK(!(gone && !out));
            gone = gone || out;
        }
    }
    // Its number scatters: neighbours in the list are not thinned together.
    u32 runs = 0;
    for (u32 i = 1; i < 2000; ++i) if (placementFadedOut(0.3f, 7000.0f, 5950.0f, i) != placementFadedOut(0.3f, 7000.0f, 5950.0f, i - 1)) ++runs;
    CHECK(runs > 800);
    if (failures == 0) std::printf("test_placement_fade: ok\n");
    return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
