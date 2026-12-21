// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ShaderClock.hpp
 * @brief   Whether a program's picture moves by itself: whether its source reads the frame clock.
 *
 * u_time.x is the clock a picture moves by. u_time.w holds the same seconds for what must not count as motion: noise that steps
 * from frame to frame, and an optional part whose owner says when it is on (GfxDevice::noteClockRead). y and z are no clock.
 */
#pragma once

#include <cctype>
#include <string_view>

namespace esengine {

/** @brief Whether @p source (an assembled GLSL or WGSL stage) reads u_time's seconds. A use it cannot place counts as one. */
inline bool readsFrameClock(std::string_view source) {
    constexpr std::string_view kClock = "u_time";
    const auto isWord = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
    const auto at = [&](std::size_t i) { return i < source.size() ? source[i] : '\0'; };
    const auto skipBlank = [&](std::size_t i) {
        while (std::isspace(static_cast<unsigned char>(at(i)))) ++i;
        return i;
    };
    for (std::size_t i = 0; i < source.size();) {
        if (at(i) == '/' && at(i + 1) == '/') {
            i = source.find('\n', i);
            if (i == std::string_view::npos) return false;
            continue;
        }
        if (at(i) == '/' && at(i + 1) == '*') {
            i = source.find("*/", i + 2);
            if (i == std::string_view::npos) return false;
            i += 2;
            continue;
        }
        if (!isWord(at(i))) { ++i; continue; }
        const std::size_t start = i;
        while (isWord(at(i))) ++i;
        if (source.substr(start, i - start) != kClock) continue;

        std::size_t next = skipBlank(i);
        // Its declaration in the injected block: `vec4 u_time;` and `u_time : vec4f`.
        if (at(next) == ';' || at(next) == ':') continue;
        if (at(next) == '.') {
            next = skipBlank(next + 1);
            bool seconds = false;
            for (; isWord(at(next)); ++next) seconds = seconds || at(next) == 'x' || at(next) == 'r' || at(next) == 's';
            if (!seconds) continue;
        } else if (at(next) == '[') {
            const char index = at(skipBlank(next + 1));
            if (index >= '1' && index <= '3') continue;
        }
        return true;
    }
    return false;
}

}  // namespace esengine
