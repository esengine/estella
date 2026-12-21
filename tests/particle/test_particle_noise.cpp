// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  test_particle_noise.cpp — the noise field read through its gradient cache is the field, to the bit.
 */
#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest.h>

#include <esengine/particle/ParticleNoise.hpp>

#include <random>

using namespace esengine;
using namespace esengine::particle;

namespace {
bool same(glm::vec2 a, glm::vec2 b) { return a.x == b.x && a.y == b.y; }
}

TEST_CASE("a cloud drifting through the field reads the same flow with the cache as without") {
    noise::GradientCache cache;
    std::mt19937 rng(7);
    std::uniform_real_distribution<f32> spread(-4.0f, 4.0f);
    int differ = 0;
    for (int frame = 0; frame < 200; ++frame) {
        const glm::vec2 centre(static_cast<f32>(frame) * 0.37f - 30.0f, static_cast<f32>(frame) * -0.21f);
        for (int i = 0; i < 64; ++i) {
            const glm::vec2 at = centre + glm::vec2(spread(rng), spread(rng));
            const i32 octaves = 1 + i % 4;
            if (!same(noise::curl(at, octaves, cache), noise::curl(at, octaves, noise::grad2))) ++differ;
        }
    }
    CHECK(differ == 0);
}

TEST_CASE("lattice points that share a slot do not answer for each other, nor an empty slot for the origin") {
    noise::GradientCache cache;
    CHECK(same(cache(0, 0), noise::grad2(0, 0)));
    int differ = 0;
    // Far more points than slots, twice over, both signs.
    for (int pass = 0; pass < 2; ++pass)
        for (i32 y = -40; y < 40; ++y)
            for (i32 x = -40; x < 40; ++x)
                if (!same(cache(x, y), noise::grad2(x, y))) ++differ;
    CHECK(differ == 0);
}
