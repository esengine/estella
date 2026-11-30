// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    FrameClock.hpp
 * @brief   The delta of a frame whose loop has no vsync timestamp: the measured
 *          gap, given out in whole display frames.
 *
 * @details A loop paced by its present (FramePacer.hpp) can only measure when a
 *          frame STARTS, which moves with the scheduler while the display shows
 *          frames evenly. Handed to a fixed-step game as it is, a steady 60 Hz
 *          reads as 8-25 ms, the physics takes 0, 1 or 2 steps a frame and the
 *          interpolation places things for moments nobody sees (issue #244).
 *
 *          So the gap is rounded to whole display frames and what rounding left
 *          over is carried to the next one: game time never strays more than one
 *          display frame from real time, a dropped frame still reads as two, and
 *          a stall passes through as measured. Plain data, testable without a
 *          device.
 */
#pragma once

#include <cmath>

namespace eshost {

class FrameClock {
public:
    /// Rounds down until a gap passes 1.75 frames, so a late callback is not read as a dropped frame.
    static constexpr double kRoundUpFrom = 0.75;
    /// A gap longer than this many display frames is a stall, and is real time.
    static constexpr double kStallFrames = 4.0;

    /**
     * The time between two frames the display is expected to show: one refresh, or the
     * cap's interval when that is a whole number of refreshes (60 fps on a 120 Hz panel).
     * 0 when the refresh rate is unknown.
     */
    static double displayFrame(double refreshHz, double capFps) {
        if (!(refreshHz > 0.0)) return 0.0;
        const double refresh = 1.0 / refreshHz;
        if (!(capFps > 0.0)) return refresh;
        const double ratio = refreshHz / capFps;
        const double whole = std::round(ratio);
        // 59.94 and 119.88 Hz panels count as whole multiples; 90 Hz against 60 does not.
        return whole >= 1.0 && std::fabs(ratio - whole) < 0.05 * whole ? refresh * whole : refresh;
    }

    /// The delta to give the game for a gap of @p measured seconds; @p frame is displayFrame().
    double step(double measured, double frame) {
        if (!(frame > 0.0) || measured > frame * kStallFrames) {
            owed_ = 0.0;
            return measured;
        }
        // A different panel rate or cap: what was owed was counted in the old one.
        if (std::fabs(frame - frame_) > frame * 0.05) owed_ = 0.0;
        frame_ = frame;
        owed_ += measured;
        double frames = std::floor(owed_ / frame + (1.0 - kRoundUpFrom));
        // A frame takes one step of time, unless that would put the game a whole frame
        // ahead of real time (a present that stopped blocking).
        if (frames < 1.0) frames = owed_ >= 0.0 ? 1.0 : 0.0;
        const double out = frames * frame;
        owed_ -= out;
        return out;
    }

    /// The next gap starts a new run (a surface lost, a first frame).
    void reset() { owed_ = 0.0; }

private:
    double owed_ = 0.0;   // real time not yet handed out; negative when ahead
    double frame_ = 0.0;
};

}  // namespace eshost
