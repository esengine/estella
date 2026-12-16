// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   Estella AOT compiler — public surface.
 *
 * @details Nothing here knows an engine until one is installed: call
 *          `installEngine` with the engine's facts before lowering anything.
 */
export * from './engine';
export * from './eir';
export * from './frontend';
export * from './verify';
export * from './interp';
export * from './inline';
export * from './abi';
export * from './codegen';
export * from './builtins';
export * from './hostCC';
