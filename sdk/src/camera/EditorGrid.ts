// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    EditorGrid.ts
 * @brief   Settings of the editor viewport grid, a resource that is never serialized or shipped enabled.
 *
 * Colors are straight-alpha RGBA; `spacing` is in world units and every `majorEvery`-th line is major.
 */
import { defineResource } from '../ecs/resource';

export type GridColor = [number, number, number, number];

export interface EditorGridData {
  /** When true (editor only), the grid renderer draws the grid this frame. */
  enabled: boolean;
  /** Minor grid line spacing, world units. */
  spacing: number;
  /** Every Nth line is drawn as a heavier major line. */
  majorEvery: number;
  /** Minor line color. */
  color: GridColor;
  /** Major line color. */
  majorColor: GridColor;
  /** One color per world axis, indexed the way a WorldAxis is: x, y, z. Which two
   *  get drawn is the work plane's answer, not this resource's. */
  axisColors: [GridColor, GridColor, GridColor];
  /** The backdrop's horizon colour for this frame, null when no backdrop shows. Written by the camera pass. @internal */
  horizon?: [number, number, number] | null;
}

export const DEFAULT_EDITOR_GRID: EditorGridData = {
  enabled: false,
  spacing: 32,
  majorEvery: 10,
  color: [1, 1, 1, 0.05],
  majorColor: [1, 1, 1, 0.1],
  axisColors: [
    [0.812, 0.357, 0.325, 0.55], // --ax-x #cf5b53
    [0.502, 0.725, 0.29, 0.55], // --ax-y #80b94a
    [0.290, 0.561, 0.839, 0.55], // --ax-z #4a8fd6
  ],
};

export const EditorGrid = defineResource<EditorGridData>({ ...DEFAULT_EDITOR_GRID }, 'EditorGrid');
