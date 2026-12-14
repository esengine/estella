// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/core/ui-visual.ts
 * @brief   UIVisual, the one UI visual; C++ derives UVs for tiled and filled modes. Geometry is the UINode's.
 */
import { defineBuiltin } from '../../ecs/component';
import type { Color, Vec2, Vec4 } from '../../types';

// Draw modes (None still takes part in order and hit tests), fill methods and origins, from the C++ ES_ENUMs.
import {
    UIVisualType,
    UIVisualFit,
    UIFillMethod as FillMethod,
    UIFillOrigin as FillOrigin,
} from '../../wasm/wasm.generated';
export { UIVisualType, UIVisualFit, FillMethod, FillOrigin };

/** The fields of the `UIVisual` component, whose tier this shape carries.
 *  @beta */
export interface UIVisualData {
    visualType: UIVisualType;
    texture: number;
    color: Color;
    /** CSS `object-fit`: Fill stretches to the box (default), Contain
     *  letterboxes the whole image inside it, Cover fills the box and crops.
     *  Ignored by NineSlice and Tiled, which exist to adapt to the box. */
    fit: UIVisualFit;
    /** Base UV sub-region offset (identity = whole texture). */
    uvOffset: Vec2;
    /** Base UV sub-region scale (identity = whole texture). */
    uvScale: Vec2;
    /** NineSlice border (texture metadata wins when present). */
    sliceBorder: Vec4;
    /** Tiled: texture repeats every tileSize px of the box. */
    tileSize: Vec2;
    /** Filled: axis to crop along. */
    fillMethod: FillMethod;
    /** Filled: edge the fill grows from. */
    fillOrigin: FillOrigin;
    /** Filled: visible fraction [0,1]. */
    fillAmount: number;
    material: number;
    enabled: boolean;
}

/**
 * What a {@link UINode} draws — a colour, a texture, a nine-slice, a tiled fill
 * or a partial one. The node decides the box; this decides what fills it.
 *
 * @beta
 */
export const UIVisual = defineBuiltin<UIVisualData>('UIVisual', {
    visualType: UIVisualType.None,
    texture: 0,
    color: { r: 1, g: 1, b: 1, a: 1 },
    fit: UIVisualFit.Fill,
    uvOffset: { x: 0, y: 0 },
    uvScale: { x: 1, y: 1 },
    sliceBorder: { x: 0, y: 0, z: 0, w: 0 },
    tileSize: { x: 32, y: 32 },
    fillMethod: FillMethod.Horizontal,
    fillOrigin: FillOrigin.Left,
    fillAmount: 1,
    material: 0,
    enabled: true,
});
