// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it } from 'vitest';
import { MinHeap } from '../src/ai/nav/minHeap';

it('keeps the navigation queue order for tied scores across growth and reuse', () => {
    const heap = new MinHeap(0);
    const scores = [7, 3, 3, 1, 1, 5, 2, 2, 2, 1, 4, 4, 7, 1, 0, 0, 2, 0, 4, 1];
    scores.forEach((score, node) => heap.push(node, score));
    expect(Array.from({ length: scores.length }, () => heap.pop())).toEqual([
        14, 15, 17, 4, 9, 19, 3, 13, 7, 16, 8, 6, 1, 2, 18, 10, 11, 5, 12, 0,
    ]);
    expect(heap.size).toBe(0);

    heap.push(8, 1);
    heap.push(9, 1);
    heap.push(10, 0);
    expect([heap.pop(), heap.pop(), heap.pop()]).toEqual([10, 8, 9]);
    expect(heap.size).toBe(0);
});
