// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   The AOT compiler, with Estella installed as its engine.
 *
 * @details The language half lives in `compiler/core` and knows no engine.
 *          Importing the compiler from here installs Estella's facts first, so
 *          the pipeline, the SDK's tests and this package's own tests all see a
 *          compiler that is ready to lower an Estella system.
 */
import { installEngine } from '../core/src/engine';
import { estellaEngine } from './engineFacts';

installEngine(estellaEngine);

export * from '../core/src/index';
export { estellaEngine } from './engineFacts';
