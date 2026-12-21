// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ParticleNoise.hpp
 * @brief   Deterministic CPU curl-noise flow field for the particle Noise module.
 *
 * No GPU path and no permutation table, so it is byte-identical on every platform. The field
 * is the curl of an fbm potential, so it is divergence-free: particles never pile
 * up in sinks or thin out at sources as with a raw noise vector field.
 */
#pragma once

#include "../core/Types.hpp"
#include "../math/Math.hpp"

#include <array>
#include <cmath>

namespace esengine::particle::noise {

// Integer hash to [0,1) with no permutation table, so the field depends only on
// the lattice coordinate.
inline f32 hash2(i32 x, i32 y) {
    u32 h = static_cast<u32>(x) * 374761393u + static_cast<u32>(y) * 668265263u;
    h = (h ^ (h >> 13)) * 1274126177u;
    h ^= h >> 16;
    return static_cast<f32>(h) * (1.0f / 4294967295.0f);
}

inline glm::vec2 grad2(i32 x, i32 y) {
    f32 a = hash2(x, y) * math::TWO_PI;
    return glm::vec2(std::cos(a), std::sin(a));
}

/**
 * @brief grad2 with the lattice points last asked for kept: a curl reads sixteen an octave, and neighbours share nearly all of them.
 * @details The answer is grad2's to the bit, so what is kept changes the cost of a field and never its shape.
 */
class GradientCache {
public:
    glm::vec2 operator()(i32 x, i32 y) {
        Slot& slot = slots_[(static_cast<u32>(x) * 73856093u ^ static_cast<u32>(y) * 19349663u) & (kSlots - 1u)];
        if (!slot.filled || slot.x != x || slot.y != y) slot = {grad2(x, y), x, y, true};
        return slot.gradient;
    }

private:
    static constexpr u32 kSlots = 256;
    struct Slot {
        glm::vec2 gradient{0.0f};
        i32 x = 0;
        i32 y = 0;
        bool filled = false;
    };
    std::array<Slot, kSlots> slots_{};
};

// Quintic fade is C2-continuous, so the finite-difference curl is smooth.
inline f32 fade(f32 t) { return t * t * t * (t * (t * 6.0f - 15.0f) + 10.0f); }

// Output is about [-1, 1]. @p grad answers a lattice point's gradient: grad2, or a GradientCache over it.
template <typename Gradient>
inline f32 perlin2(glm::vec2 p, Gradient&& grad) {
    glm::vec2 pi = glm::floor(p);
    glm::vec2 pf = p - pi;
    auto x0 = static_cast<i32>(pi.x);
    auto y0 = static_cast<i32>(pi.y);

    f32 n00 = glm::dot(grad(x0, y0), pf - glm::vec2(0.0f, 0.0f));
    f32 n10 = glm::dot(grad(x0 + 1, y0), pf - glm::vec2(1.0f, 0.0f));
    f32 n01 = glm::dot(grad(x0, y0 + 1), pf - glm::vec2(0.0f, 1.0f));
    f32 n11 = glm::dot(grad(x0 + 1, y0 + 1), pf - glm::vec2(1.0f, 1.0f));

    f32 ux = fade(pf.x);
    f32 uy = fade(pf.y);
    f32 nx0 = math::lerp(n00, n10, ux);
    f32 nx1 = math::lerp(n01, n11, ux);
    return math::lerp(nx0, nx1, uy);
}

// Normalised so the result stays about [-1, 1] for any octave count.
template <typename Gradient>
inline f32 fbm2(glm::vec2 p, i32 octaves, Gradient&& grad) {
    f32 sum = 0.0f, amp = 1.0f, freq = 1.0f, norm = 0.0f;
    i32 n = octaves < 1 ? 1 : (octaves > 8 ? 8 : octaves);
    for (i32 i = 0; i < n; ++i) {
        sum += amp * perlin2(p * freq, grad);
        norm += amp;
        freq *= 2.0f;
        amp *= 0.5f;
    }
    return norm > 0.0f ? sum / norm : 0.0f;
}

// Returns a roughly unit-scale velocity that the sim scales by noiseStrength.
// `sample` is already in noise space: callers apply frequency and scroll first.
template <typename Gradient>
inline glm::vec2 curl(glm::vec2 sample, i32 octaves, Gradient&& grad) {
    constexpr f32 e = 0.1f;  // A fraction of a lattice cell.
    f32 dpdx = fbm2(sample + glm::vec2(e, 0.0f), octaves, grad) -
               fbm2(sample - glm::vec2(e, 0.0f), octaves, grad);
    f32 dpdy = fbm2(sample + glm::vec2(0.0f, e), octaves, grad) -
               fbm2(sample - glm::vec2(0.0f, e), octaves, grad);
    // curl(ψ) = (∂ψ/∂y, -∂ψ/∂x); the 0.25 tames the /(2e) gain so noiseStrength
    // reads roughly as a peak advection speed in px/s.
    return glm::vec2(dpdy, -dpdx) * (0.25f / (2.0f * e));
}

}  // namespace esengine::particle::noise
