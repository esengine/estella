// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    core.ts
 * @brief   ESEngine SDK — public API barrel (no platform initialization)
 *
 * The exports live in the topic-grouped `core-*` files; consumers import from
 * the package root (`esengine`), not from those files.
 */

export * from './core-runtime';
export * from './core-plugins';
export * from './core-render';
export * from './core-ui';
export * from './core-content';
export * from './core-sys';
