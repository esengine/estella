// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    bundlerResolve.ts
 * @brief   The `pluginData` a resolve plugin passes when it asks the bundler to resolve a path itself.
 *
 * Every plugin that re-resolves passes this one value and steps aside when it sees it; two plugins with separate
 * markers would ask each other for the same path forever.
 */
export const BUNDLER_RESOLVES = Symbol('estella:bundler-resolves');
