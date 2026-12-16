// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    hostCC.ts
 * @brief   The host C compiler helpers, at the path the editor imports them by.
 *
 * @details They live in the compiler core. The editor's main process needs only
 *          these, and importing the whole compiler there would load TypeScript
 *          and install Estella's facts for nothing.
 */
export * from '../core/src/hostCC';
