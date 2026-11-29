// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it } from 'vitest';
import { orderSceneSiblings } from '../src/scene/sceneHierarchy';

it('keeps matching sibling prefixes and repairs only the conflicting groups', () => {
    const row = (id: number, parent: number | null, children: number[] = []) =>
        ({ id, parent, children, name: String(id), components: [] });
    const rows = [
        row(2, 1), row(12, 10), row(1, null, [2, 3]), row(3, 1),
        row(10, null, [11, 999, 11]), row(11, 10), row(4, 1), row(13, 10),
        row(20, null, [21, 999]), row(21, 20), row(30, null, [31, 999]),
        row(31, 30), row(32, 30), row(40, null, [42]), row(41, 40), row(42, 40),
    ];
    const expected = [2, 11, 1, 3, 10, 12, 4, 13, 20, 21, 30, 31, 32, 40, 42, 41];
    // Children can precede their parent. A stale or duplicate entry cannot displace
    // a row outside that parent's own slots, including a later unlisted sibling.
    orderSceneSiblings(rows);
    expect(rows.map(row => row.id)).toEqual(expected);
    orderSceneSiblings(rows);
    expect(rows.map(row => row.id)).toEqual(expected);
});
