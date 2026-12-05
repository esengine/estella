// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ssrPyramid.ts
 * @brief   The shape of the screen-space reflections' depth pyramid, which the effect's passes and its shaders agree on.
 */

/** How many levels the SSR's depth pyramid has past the depth itself: each half the size of the one before, the last a 64th of the screen. */
export const SSR_DEPTH_LEVELS = 6;
