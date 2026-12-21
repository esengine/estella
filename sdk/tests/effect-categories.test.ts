// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Every effect the engine registers names its category: the editor's Add Effect menu groups by it, and one
 *        without lands under Other.
 */
import { expect, it } from 'vitest';
import { getAllEffectDefs } from '../src/postprocess/effects';

it('every built-in post effect has a category', () => {
    const defs = getAllEffectDefs();
    expect(defs.length).toBeGreaterThan(30);
    expect(defs.filter((d) => !d.category).map((d) => d.type)).toEqual([]);
});
