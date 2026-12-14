// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    env.ts
 * @brief   Editor/play mode accessors over {@link AppContext}.
 */
import { getDefaultContext, type AppContext } from './context';

export function setEditorMode(active: boolean): void {
    getDefaultContext().editorMode = active;
}

export function isEditor(): boolean {
    return getDefaultContext().editorMode;
}

export function isRuntime(): boolean {
    return !getDefaultContext().editorMode;
}

export function setPlayMode(active: boolean): void {
    getDefaultContext().playMode = active;
}

export function isPlayMode(): boolean {
    return getDefaultContext().playMode;
}

/**
 * Run condition for gameplay (simulation-advancing) systems: true outside an
 * editor, or inside an editor only while play mode is active. In editor edit
 * mode it returns false, freezing gameplay while render/transform/layout
 * systems (which do not use this gate) keep ticking.
 */
export function playModeOnly(): boolean {
    return playsInContext(getDefaultContext());
}

/** @internal A platform surface follows the mode of the App that acquired it. */
export function playsInContext(ctx: AppContext): boolean {
    return !ctx.editorMode || ctx.playMode;
}

// Lets particles and trails advance in edit mode for authoring. A module global, so play realms stay false.
let fxEditPreview = false;

/** Editor-only: advance FX simulations (particles, trails) in edit mode. */
export function setFxEditPreview(enabled: boolean): void {
    fxEditPreview = enabled;
}

export function isFxEditPreview(): boolean {
    return fxEditPreview;
}

/** Run condition for FX systems: gameplay rules, plus the authoring preview. */
export function fxPreviewOrPlayMode(): boolean {
    return fxEditPreview || playModeOnly();
}

// =============================================================================
// Color space (project rendering.colorSpace)
// =============================================================================

let linearColor = false;

/** Declared at app creation, before textures upload / shaders compile. */
export function setLinearColorSpace(linear: boolean): void {
    linearColor = linear;
}

/** Whether the renderer runs the linear-light pipeline this session. */
export function linearColorSpace(): boolean {
    return linearColor;
}

/**
 * Whether a texture is sampled through sRGB decode: colour is, under the linear
 * pipeline, unless its import settings say it holds data (a normal map, packed
 * roughness), which decoded as colour would bend every value below one.
 */
export function samplesAsSrgb(srgb?: boolean): boolean {
    return linearColor && (srgb ?? true);
}
