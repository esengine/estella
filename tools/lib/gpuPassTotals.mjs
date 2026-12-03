// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** Sum a frame's disjoint timing queries into their enclosing render passes. */
export function gpuPassTotals(scopes) {
    const passes = {};
    for (const [name, ms] of Object.entries(scopes)) {
        if (!name.startsWith('pass/') || !Number.isFinite(ms) || ms < 0) continue;
        const end = name.indexOf('/', 'pass/'.length);
        const pass = end < 0 ? name : name.slice(0, end);
        passes[pass] = (passes[pass] ?? 0) + ms;
    }
    return passes;
}
