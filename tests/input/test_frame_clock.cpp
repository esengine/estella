// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  The native hosts' frame clock (native/host/FrameClock.hpp): a jittery
 *        measured gap becomes whole display frames without drifting from real
 *        time.
 */
#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest.h>

#include <cmath>

#include "FrameClock.hpp"

using eshost::FrameClock;

namespace {
constexpr double k60 = 1.0 / 60.0;
double ms(double v) { return v / 1000.0; }
}  // namespace

TEST_CASE("callbacks that jitter around a steady display read one frame each") {
    FrameClock clock;
    // Gaps of 8-25 ms, as measured on a phone showing a frame every 16.6 ms.
    const double jitter[] = {0.0, 8.0, -8.0, 4.0, -3.0, 7.0, -7.5, 1.0, -1.0, 0.0};
    double last = 0.0;
    for (int i = 1; i <= 600; ++i) {
        const double arrival = i * k60 + ms(jitter[i % 10]);
        CHECK(clock.step(arrival - last, k60) == doctest::Approx(k60));
        last = arrival;
    }
}

TEST_CASE("a dropped frame reads as two") {
    FrameClock clock;
    clock.step(k60, k60);
    CHECK(clock.step(2 * k60, k60) == doctest::Approx(2 * k60));
    CHECK(clock.step(k60, k60) == doctest::Approx(k60));
}

TEST_CASE("game time stays within one frame of real time at any steady rate") {
    for (const double gap : {ms(8.0), ms(16.0), ms(17.3), ms(22.2), ms(25.0), ms(40.0)}) {
        FrameClock clock;
        double real = 0.0, game = 0.0;
        for (int i = 0; i < 2000; ++i) {
            real += gap;
            game += clock.step(gap, k60);
            REQUIRE(std::fabs(real - game) <= k60 + 1e-9);
        }
    }
}

TEST_CASE("a stall, and a host that cannot name its refresh rate, pass through") {
    FrameClock clock;
    CHECK(clock.step(0.2, k60) == 0.2);
    CHECK(clock.step(ms(11.0), 0.0) == ms(11.0));
}

TEST_CASE("a cap that divides the refresh rate sets the frame") {
    CHECK(FrameClock::displayFrame(60.0, 60.0) == doctest::Approx(k60));
    CHECK(FrameClock::displayFrame(120.0, 60.0) == doctest::Approx(k60));
    CHECK(FrameClock::displayFrame(119.88, 60.0) == doctest::Approx(2.0 / 119.88));
    CHECK(FrameClock::displayFrame(120.0, 30.0) == doctest::Approx(1.0 / 30.0));
    CHECK(FrameClock::displayFrame(90.0, 60.0) == doctest::Approx(1.0 / 90.0));
    CHECK(FrameClock::displayFrame(60.0, 120.0) == doctest::Approx(k60));
    CHECK(FrameClock::displayFrame(144.0, 0.0) == doctest::Approx(1.0 / 144.0));
    CHECK(FrameClock::displayFrame(0.0, 60.0) == 0.0);
}
