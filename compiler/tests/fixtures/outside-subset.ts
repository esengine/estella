// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    outside-subset.ts
 * @brief   Systems that must NOT compile.
 *
 * @details Each names one rule of the subset; subset.test.ts asserts the
 *          diagnostic points at the line and says why.
 */
import { defineComponent, defineResource, defineSystem, Query, Mut, Res, ResMut, Camera, Time, Transform } from 'esengine';

export const Speed = defineComponent('FixtureSpeed', { value: 100 });

/** A switch: not a statement the subset lowers yet. */
export const switching = defineSystem(
    [Query(Mut(Transform), Speed)],
    (query) => {
        for (const [_e, t, s] of query) {
            switch (s.value) {
                case 1: t.position.x += 1; break;
                default: break;
            }
        }
    },
    { name: 'FixtureSwitching' },
);

/** A field the component does not declare — a typo, caught at compile time. */
export const typoField = defineSystem(
    [Query(Mut(Transform), Speed)],
    (query) => {
        for (const [_e, t, s] of query) {
            t.position.x += s.valeu;
        }
    },
    { name: 'FixtureTypo' },
);

/**
 * A Math operation with no exactly specified answer. Refused on purpose: a native
 * backend and the interpreter would be free to disagree. (`Math.sin` compiles:
 * Estella runs a project's as its own exact one on both roads.)
 */
export const trig = defineSystem(
    [Query(Mut(Transform), Speed), Res(Time)],
    (query, time) => {
        for (const [_e, t, s] of query) {
            t.position.x += Math.tan(s.value * time.delta);
        }
    },
    { name: 'FixtureTrig' },
);

// No annotation: the subset takes a parameter's type from the source, and there
// is nothing here to take.
function damp(v): number {
    return v * 0.5;
}

/** A call: nothing outside the intrinsics is reachable from a compiled system. */
export const calling = defineSystem(
    [Query(Mut(Transform), Speed), Res(Time)],
    (query, time) => {
        for (const [_e, t, s] of query) {
            t.position.x += damp(s.value) * time.delta;
        }
    },
    { name: 'FixtureCalling' },
);

/** Writing a component the query did not ask to write. */
export const writesReadOnly = defineSystem(
    [Query(Transform, Speed)],
    (query) => {
        for (const [_e, t, s] of query) {
            t.position.x += s.value;
        }
    },
    { name: 'FixtureWritesReadOnly' },
);

const LIMIT = 42;

/** Assigning to a module constant: it is a value, not storage. */
export const writesConst = defineSystem(
    [Query(Mut(Transform), Speed)],
    (query) => {
        for (const [_e, t, s] of query) {
            t.position.x = LIMIT + s.value;
            LIMIT.foo = 1;
        }
    },
    { name: 'FixtureWritesConst' },
);

/**
 * The same refusal as `FixtureTrig`, but PROMISED.
 *
 * @compiled
 * Without the marker a system that stops compiling just gets slower and nothing
 * goes red; with it, the refusal is an error naming this line.
 */
export const promised = defineSystem(
    [Query(Mut(Transform), Speed), Res(Time)],
    (query, time) => {
        for (const [_e, t, s] of query) {
            t.position.x += Math.tan(s.value * time.delta + 1);
        }
    },
    { name: 'FixturePromised' },
);

/**
 * Marked, and inside the subset: the promise is kept.
 *
 * @compiled
 */
export const promiseKept = defineSystem(
    [Query(Mut(Transform), Speed), Res(Time)],
    (query, time) => {
        for (const [_e, t, s] of query) {
            t.position.x += s.value * time.delta;
        }
    },
    { name: 'FixturePromiseKept' },
);

/**
 * An integer leaf written a sum. `Camera.priority` is an i32 in the C++ struct:
 * a value past its range or a fraction is converted differently on each road, so
 * compiled code writes one only a whole number it can show is in range.
 */
export const integerField = defineSystem(
    [Query(Mut(Camera))],
    (query) => {
        for (const [, camera] of query) {
            camera.priority = camera.priority + 1;
        }
    },
    { name: 'FixtureIntegerField' },
);

/** A composite written whole with `z` left out: the interpreter would store undefined there. */
export const partialWhole = defineSystem(
    [Query(Mut(Transform))],
    (query) => {
        for (const [, transform] of query) transform.position = { x: 1, y: 2 };
    },
    { name: 'FixturePartialWhole' },
);

/** A resource from `.get()` held by a `let`, which a later line could point at another object. */
export const letsResource = defineSystem(
    [ResMut(Time)],
    (time) => {
        let t = time.get();
        t.delta = t.delta * 2;
    },
    { name: 'FixtureLetsResource' },
);

/** `.get()` on a Res, which is the resource itself and has no such method. */
export const getsRes = defineSystem(
    [Res(Time)],
    (time) => {
        const t = time.get();
        void t;
    },
    { name: 'FixtureGetsRes' },
);

/** A write to the ResMut wrapper, not the resource: the interpreter sets a field nothing reads. */
export const writesWrapper = defineSystem(
    [ResMut(Time)],
    (time) => {
        time.delta = 1;
    },
    { name: 'FixtureWritesWrapper' },
);

/** A resource with an object field: its number and string are in the block, the object stays on the host. */
export const Mode = defineResource({ speed: 1, label: 'run', spawn: { x: 0 } }, 'FixtureMode');

/** Reads the object, which the block does not carry. */
export const readsHostField = defineSystem(
    [Res(Mode)],
    (mode) => {
        const x = mode.spawn.x;
        void x;
    },
    { name: 'FixtureReadsHostField' },
);

/** Writes a number and a string of the same resource through `.get()`: compiled. */
export const writesMirrored = defineSystem(
    [ResMut(Mode)],
    (modeMut) => {
        const m = modeMut.get();
        m.speed = m.speed * 2;
        if (m.label === 'run') m.label = 'walk';
    },
    { name: 'FixtureWritesMirrored' },
);

/** A fraction written to an integer leaf, which each road would convert its own way. */
export const writesFraction = defineSystem(
    [Query(Mut(Camera))],
    (query) => {
        for (const [, camera] of query) camera.priority = 2.5;
    },
    { name: 'FixtureWritesFraction' },
);

/** A field read and written straight off `.get()`: compiled, as through `const t = time.get()`. */
export const getPath = defineSystem(
    [ResMut(Time)],
    (time) => {
        if (time.get().delta > 1) time.get().delta = 1;
    },
    { name: 'FixtureGetPath' },
);
