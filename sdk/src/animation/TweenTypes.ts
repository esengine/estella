// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TweenTypes.ts
 * @brief   Shared tween enums and types at the wasm boundary.
 */

import type { EasingType } from './Easing';
import type { LoopMode } from '../wasm/wasm.generated';

/** Generated from C++ TweenData.hpp; they cross as bare numbers, so a drift would go unnoticed. */
export { TweenState, LoopMode } from '../wasm/wasm.generated';

export interface TweenOptions {
    easing?: EasingType;
    delay?: number;
    loop?: LoopMode;
    loopCount?: number;
}
