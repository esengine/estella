// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    core-plugins.ts
 * @brief   ESEngine SDK — plugin wiring surface (manual plugin composition)
 *
 * For a host composing an App plugin by plugin instead of using `webAppFactory.ts`:
 * the UI pipeline and the side-module plugins. Physics and Spine ship as wasm side
 * modules with full APIs on their subpaths; the main barrel mirrors only their wiring.
 */

// The composed UI pipeline; the plugins below are for granular wiring.
export { uiPlugins } from './app/uiPlugins';
export { uiPlugin, UIPlugin } from './ui/ui-plugin';
export { textPlugin, TextPlugin } from './ui/text/plugin';
export { uiMaskPlugin, UIMaskPlugin } from './ui/render/mask';
export { contentRectPlugin, ContentRectPlugin } from './ui/render/content-rect';
export { uiInteractionPlugin, UIInteractionPlugin } from './ui/input/interaction';
export { uiLayoutPlugin, UILayoutPlugin } from './ui/layout/layout';
export { uiRenderOrderPlugin, UIRenderOrderPlugin } from './ui/render/render-order';
export { uiVisibilityPlugin, UIVisibilityPlugin } from './ui/core/visibility';
export { textInputPlugin, TextInputPlugin } from './ui/text/text-input-plugin';
export { dragPlugin, DragPlugin } from './ui/input/drag';
export { focusPlugin, FocusPlugin } from './ui/input/focus';
export { safeAreaPlugin, SafeAreaPlugin } from './ui/layout/safe-area';

// Not from the barrel: importing `./physics` INSTALLS it (physics/index.ts), and
// core is in every package — the install would follow it there and no bundler
// could drop a subsystem the project never uses.
export { Physics2DPlugin, Physics2DEvents, Physics2D } from './physics/Physics2DPlugin';
export { loadPhysicsModule } from './physics/PhysicsModuleLoader';
// Mirrored so an editor palette or game code can spell `trigger_enter` without
// importing the side module.
export { Physics2DEventType, type Physics2DContactEventData } from './physics/PhysicsEventBridge';
// The native host maps every `esengine/*` import onto one global, so a symbol the
// main entry does not carry reaches a game that imports the subpath as `undefined`.
export { Physics3DPlugin, Physics3D } from './physics3d/Physics3DPlugin';
export { Physics3DEvents } from './physics3d/Physics3DModule';
export { SpinePlugin, SpineEvents, Spine } from './spine/SpinePlugin';
// Here for the same one-global reason as Physics3D.
export { DragonBonesPlugin, dragonBonesPlugin, DragonBones } from './dragonbones/DragonBonesPlugin';

export { PostProcessPlugin, postProcessPlugin } from './postprocess';
