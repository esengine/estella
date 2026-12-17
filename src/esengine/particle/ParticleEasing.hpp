// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../core/Types.hpp"
#include "../animation/EasingFunctions.hpp"
#include "../ecs/components/ParticleEmitter.hpp"

namespace esengine::particle {

// The ES_ENUM ParticleEasing beside the component fields is the enum's single source.
using EasingType = ecs::ParticleEasing;

// Particle keeps its own 4-value enum because it is serialized data; the curves
// are the shared quad easings.
inline f32 applyEasing(EasingType type, f32 t) {
    switch (type) {
        case EasingType::EaseIn:    return animation::easeInQuad(t);
        case EasingType::EaseOut:   return animation::easeOutQuad(t);
        case EasingType::EaseInOut: return animation::easeInOutQuad(t);
        case EasingType::Linear:
        default:                    return animation::easeLinear(t);
    }
}

}  // namespace esengine::particle
