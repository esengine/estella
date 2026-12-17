// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    helper-systems.ts
 * @brief   A system calling helpers of statements that hold arrays, strings and
 *          an object held by value: compiled, they allocate on the engine's
 *          heap, keep their literals in the state block above their stack, and
 *          write nothing where the engine keeps its own data.
 */
import { defineComponent } from '../../src/ecs/component';
import { defineSystem } from '../../src/ecs/system';
import { Query, Mut } from '../../src/ecs/query';

export const Gauge = defineComponent('HelperGauge', { v: 1, sum: 0, text: 0 });

interface V { x: number; y: number }

function spread(n: number): number {
    const xs: number[] = [];
    for (let i = 0; i < Math.floor(Math.abs(n)) % 24; i++) xs.push(i * 0.75 - n);
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += xs[i]! * (i % 3 === 0 ? -1 : 1);
    return s + xs.length;
}

function caption(n: number): number {
    let t = 'gauge ';
    for (let i = 0; i < 3; i++) t += String(n * 0.5 + i) + (i < 2 ? '; ' : '');
    return t.length + t.lastIndexOf(';') + (t.includes('e') ? 1000 : 0);
}

function turn(n: number): number {
    const a: V = { x: n, y: 1 - n };
    const b: V = { x: a.y * 2, y: a.x * 3 };
    return b.x - b.y;
}

/**
 * @compiled
 */
export const gaugeSystem = defineSystem(
    [Query(Mut(Gauge))],
    (query) => {
        for (const [, g] of query) {
            g.sum = g.sum + spread(g.v);
            g.text = caption(g.v);
            g.v = g.v + turn(g.v) * 0.01 + 1;
        }
    },
    { name: 'HelperGaugeStep' },
);
