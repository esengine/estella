// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  esengine/skeletal-animation — the animator graph and grip poses.
 *
 * The names are also exported from `esengine`; importing this subpath is what
 * installs them on a lean entry.
 */
export {
    Animator, AnimatorController, AnimatorControllerAPI,
    type AnimatorData, type AnimatorControllerDef,
} from '../animation/Animator';
export { SkeletalAnimationPlugin, skeletalAnimationPlugin } from '../animation/SkeletalAnimationPlugin';
export { GripPose, GripSurface, GripProfile, GripHolder } from '../animation';

import { registerSkeletalAnimationSupport } from '../animation/skeletalAnimationSupport';

registerSkeletalAnimationSupport();
