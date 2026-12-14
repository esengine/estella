// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../../core/Types.hpp"
#include "../../core/Reflection.hpp"
#include "../../math/Math.hpp"
#include "../../resource/Handle.hpp"

namespace esengine::ecs {

/** @brief How a UIVisual fills its box: None, SolidColor, Image, NineSlice, Tiled or Filled. */
ES_ENUM(stability=beta)
enum class UIVisualType : u8 {
    None,
    SolidColor,
    Image,
    NineSlice,
    Tiled,
    Filled
};

/** @brief Filled mode: linear Horizontal/Vertical, or Radial 90/180/360 clockwise from fillOrigin. */
ES_ENUM(stability=beta)
enum class UIFillMethod : u8 {
    Horizontal,
    Vertical,
    Radial360,
    Radial90,
    Radial180
};

ES_ENUM(stability=beta)
enum class UIFillOrigin : u8 {
    Left,
    Right,
    Bottom,
    Top
};

/** @brief CSS `object-fit`: Fill stretches, Contain letterboxes, Cover crops. */
ES_ENUM(stability=beta)
enum class UIVisualFit : u8 {
    Fill,
    Contain,
    Cover
};

/** @brief The one UI visual; UIElementPlugin derives UVs from `uvOffset`/`uvScale`. Geometry is the UINode's. */
ES_COMPONENT(renderable=enabled, stability=beta)
struct UIVisual {
    ES_PROPERTY()
    UIVisualType visualType{UIVisualType::None};

    ES_PROPERTY(asset = texture)
    resource::TextureHandle texture;

    ES_PROPERTY(animatable)
    glm::vec4 color{1.0f, 1.0f, 1.0f, 1.0f};

    // How the texture fills the box. Ignored by NineSlice and Tiled, whose
    // whole point is to adapt to the box rather than preserve a ratio.
    ES_PROPERTY(tooltip="How the image fits its box: Fill stretches, Contain letterboxes it whole, Cover fills and crops.")
    UIVisualFit fit{UIVisualFit::Fill};

    // Base sub-region (identity = whole texture); Tiled/Filled build on it.
    ES_PROPERTY()
    glm::vec2 uvOffset{0.0f, 0.0f};
    ES_PROPERTY()
    glm::vec2 uvScale{1.0f, 1.0f};

    // NineSlice border override (texture metadata wins when present).
    ES_PROPERTY()
    glm::vec4 sliceBorder{0.0f};

    // Tiled: texture repeats every tileSize px of the box.
    ES_PROPERTY()
    glm::vec2 tileSize{32.0f, 32.0f};

    // Filled: crop to fillAmount [0,1] along method/origin.
    ES_PROPERTY()
    UIFillMethod fillMethod{UIFillMethod::Horizontal};
    ES_PROPERTY()
    UIFillOrigin fillOrigin{UIFillOrigin::Left};
    ES_PROPERTY(animatable)
    f32 fillAmount{1.0f};

    ES_PROPERTY(asset = material)
    u32 material{0};

    ES_PROPERTY()
    bool enabled{true};

    // Render order assigned by UIRenderOrderSystem (not serialized).
    i32 uiOrder{0};

    // Mask bit of the owning Canvas' layer, for Camera.cullingMask. Assigned by the
    // same walk as uiOrder (not serialized), because a UI draw's `layer` is order.
    u32 uiCullBit{0};

    UIVisual() = default;
};

}  // namespace esengine::ecs
