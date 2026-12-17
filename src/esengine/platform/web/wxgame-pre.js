// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    wxgame-pre.js
 * @brief   WeChat MiniGame extern-pre-js: the browser globals -sENVIRONMENT=web reads at module evaluation.
 */

// Keep it minimal: SDK code detects a non-browser host by the absence of
// createElement, body and the like, and skips DOM features such as TextInputPlugin.
if (typeof window === 'undefined') { globalThis.window = globalThis; }
if (typeof document === 'undefined') { globalThis.document = {}; }
