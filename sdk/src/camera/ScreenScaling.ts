// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ScreenScaling.ts
 * @brief   Project-level design resolution and screen fit, independent of any UI Canvas.
 *
 * With `scaleMode` 0..4 it overrides the Canvas fit for camera and UI layout alike (see
 * CameraPlugin.resolveFitSource). SCREEN_FIT_OFF keeps the Canvas fit, else the raw orthoSize.
 */
import { defineResource } from '../ecs/resource';
import { RenderResolution } from './presentPlan';

/** `scaleMode` sentinel: no camera fit — the camera uses its own orthoSize (default). */
export const SCREEN_FIT_OFF = -1;

export interface ScreenScalingData {
  /** Design (reference) resolution width in px — the horizontal reference the fit uses. */
  designWidth: number;
  /** Design (reference) resolution height in px. */
  designHeight: number;
  /** A {@link CanvasScaleMode} (FixedWidth=0 … Match=4), or {@link SCREEN_FIT_OFF} (-1). */
  scaleMode: number;
  /** Match-mode blend 0..1 (0 = fit width, 1 = fit height); ignored for other modes. */
  matchWidthOrHeight: number;
  /**
   * Whether the scene renders at its own resolution and is then scaled to the
   * surface, or straight to the surface. See {@link RenderResolution}. Optional
   * because a project file written before it existed must still read; absent
   * means `Surface`, which is the behaviour every project already had.
   */
  renderPolicy?: RenderResolution;
}

/** Off by default (scaleMode = -1) ⇒ zero behavior change for a project that never
 *  opts into a camera fit. Dimensions default to the engine's Canvas default. */
export const DEFAULT_SCREEN_SCALING: ScreenScalingData = {
  designWidth: 1920,
  designHeight: 1080,
  scaleMode: SCREEN_FIT_OFF,
  matchWidthOrHeight: 0.5,
  renderPolicy: RenderResolution.Surface,
};

export const ScreenScaling = defineResource<ScreenScalingData>({ ...DEFAULT_SCREEN_SCALING }, 'ScreenScaling');
