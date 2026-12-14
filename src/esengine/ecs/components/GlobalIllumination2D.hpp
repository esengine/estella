// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    GlobalIllumination2D.hpp
 * @brief   Enables 2D global illumination from Emitter2D shapes and ShadowCaster2D walls (first one read).
 * @details Radiance cascades; Lit 2D surfaces add the result to ambient.
 */
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"

namespace esengine::ecs {

/**
 * @brief The 2D scene's global illumination: on, how strong, and at what size it is worked out.
 */
ES_COMPONENT(renderable=enabled)
struct GlobalIllumination2D {
    /** @brief What the gathered light is multiplied by before a surface adds it. */
    ES_PROPERTY(animatable, min=0, tooltip="What the gathered light is multiplied by before a surface adds it.")
    f32 intensity{1.0f};

    /**
     * @brief The size it is worked out at, as a share of the camera's view on a side.
     * @details What a surface reads is smooth, so a half-size gather (the default) costs a quarter of a full one and shows
     *          little difference; small emitters and thin walls want more. From an eighth to the whole view.
     */
    ES_PROPERTY(min=0.125, max=1, step=0.125, slider, tooltip="The size it is worked out at, as a share of the camera's view on a side. Smaller is cheaper; small emitters and thin walls want more.")
    f32 resolution{0.5f};

    /**
     * @brief How much of the light that reaches a ShadowCaster2D it gives back, 0 to 1: the walls' albedo.
     * @details A wall gives out the light the last frame found at it, times this, so a lit wall lights the floor beside it
     *          and every frame adds one more bounce. 0 is walls that only block.
     */
    ES_PROPERTY(animatable, min=0, max=1, slider, tooltip="How much of the light reaching a ShadowCaster2D it gives back (the walls' albedo). 0 is walls that only block.")
    f32 bounce{0.5f};

    /**
     * @brief How far past the view's edges the light is gathered, as a share of the view on each side, 0 to 1.
     * @details An emitter or a wall just off screen still lights or shades what is on it. The gather grows with it (an eighth
     *          on each side, the default, is 1.56 times the area at the same detail; a quarter, 2.25 times), and what lies
     *          past the margin gives nothing.
     */
    ES_PROPERTY(min=0, max=1, slider, tooltip="How far past the view's edges the light is gathered, as a share of the view on each side. Emitters and walls within it light and shade what is on screen; more costs more.")
    f32 margin{0.125f};

    /**
     * @brief Merge the cascades with a ray to each probe of the next one rather than one ray and a filter (the bilinear fix).
     * @details Takes out the faint grid the light can show far from an emitter and the light a probe across a wall lends
     *          through it, for about four times the cascades' cost below the top one.
     */
    ES_PROPERTY(tooltip="Merge the cascades with a ray to each probe of the next one (the bilinear fix): no faint grid far from an emitter and no light through thin walls, for about four times the cascades' cost.")
    bool smooth{false};

    /**
     * @brief Multiplies sprites' emissive contribution to GI; 0 leaves them out. Placed as a plain quad; parallax
     * sprites are skipped.
     */
    ES_PROPERTY(animatable, min=0, optional, tooltip="How much of a sprite's glow (its material's emissive) lights the scene around it. 0 leaves glowing sprites out.")
    f32 emissive{1.0f};

    /** @brief Disabled, the scene has no 2D global illumination. */
    ES_PROPERTY()
    bool enabled{true};

    bool operator==(const GlobalIllumination2D&) const = default;
};

}  // namespace esengine::ecs
