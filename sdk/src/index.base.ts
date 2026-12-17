// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.base.ts
 * @brief   ESEngine SDK - Web entry, minus the optional subsystems
 *
 * `index` is this plus every optional subsystem; `index.lean` is this alone,
 * for a package that imports back the subpaths its own content uses. The
 * prologue both run is `installWebEntry`, which they CALL: this file is not one
 * package.json declares side-effectful, so nothing here may have an effect.
 */
export * from './core';
export * from './runtime/webAppFactory';

// For an embedding host to compare against the wasm it loads; the fatal check is
// the runtime bridge handshake's.
export { ABI_LAYOUT_HASH } from './ecs/component.generated';

// Immersive VR on the web (WebXR): a headset browser, or a desktop one with a headset. Web only: a mini-game or a device has
// no WebXR, so it is here and not in the shared core.
export { vrSupported, enterVR, exitVR, inVR, mountVRButton, type EnterVROptions } from './xr/immersive';
export { xrPresentation, type XRPresentationState, type XREyeView, type XRControllerState, type XRPoseLike, type XRHand } from './xr/xrPresentation';
export { XRController, XRHead, XRControllerPose, type XRControllerData } from './xr/xrComponents';
export type { FrameSource } from './app/app';
