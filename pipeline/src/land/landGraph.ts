// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  landGraph.ts — a land's steps read and changed as a graph: what a node editor does to a `.esland`.
 *
 * The file stays a list run in order. A graph edit works on a source with every id, wire and salt written out, and leaves
 * the steps ordered so each names only steps before it; `output` says which of them the land is.
 */
import type { LandSource, LandStep, Point2 } from './landSource';

/** The ids of the steps a step reads: its ground's, then the one it combines with. */
export function landInputsOf(step: LandStep): string[] {
    return [...(typeof step.input === 'string' ? [step.input] : []), ...(step.op === 'combine' && step.with !== undefined ? [step.with] : [])];
}

/** An id of `op` that no step has. */
function freshId(taken: ReadonlySet<string>, op: string): string {
    if (!taken.has(op)) return op;
    for (let k = 2; ; k++) if (!taken.has(`${op}${k}`)) return `${op}${k}`;
}

/**
 * The source with an id and a salt on every step, every input written (the step before where it named none, null where it
 * starts a way) and `output` named: it bakes to the same ground, and goes on doing so as steps are moved about.
 */
export function explicitLand(source: LandSource): LandSource {
    const taken = new Set(source.steps.flatMap((s) => (s.id ? [s.id] : [])));
    let before: string | null = null;
    const steps = source.steps.map((step, index) => {
        const id = step.id ?? freshId(taken, step.op);
        taken.add(id);
        const input = step.input === undefined ? before : step.input;
        before = id;
        return { ...step, id, input, salt: step.salt ?? index } as LandStep;
    });
    return { ...source, steps, output: source.output ?? before! };
}

/** The id of the step the land ends as. */
export const landOutputOf = (source: LandSource): string | null => source.output ?? source.steps[source.steps.length - 1]?.id ?? null;

/** Every step `id` reads, directly or through others, and itself. */
export function landUpstream(steps: readonly LandStep[], id: string): Set<string> {
    const byId = new Map(steps.map((s) => [s.id!, s]));
    const seen = new Set<string>();
    const walk = (at: string): void => {
        const step = byId.get(at);
        if (!step || seen.has(at)) return;
        seen.add(at);
        for (const from of landInputsOf(step)) walk(from);
    };
    walk(id);
    return seen;
}

/** The steps in an order the bake can run: each after what it reads, otherwise as they were. Throws where they make a ring. */
export function orderLand(steps: readonly LandStep[]): LandStep[] {
    const byId = new Map(steps.map((s) => [s.id!, s]));
    const out: LandStep[] = [], done = new Set<string>(), open = new Set<string>();
    const put = (id: string): void => {
        const step = byId.get(id);
        if (!step || done.has(id)) return;
        if (open.has(id)) throw new Error(`the steps read each other in a ring through "${id}"`);
        open.add(id);
        for (const from of landInputsOf(step)) put(from);
        open.delete(id);
        done.add(id);
        out.push(step);
    };
    for (const step of steps) put(step.id!);
    return out;
}

const rewired = (source: LandSource, steps: readonly LandStep[], output = landOutputOf(source)): LandSource =>
    ({ ...source, steps: orderLand(steps), ...(output ? { output } : {}) });

/**
 * Wires step `from` into step `to`: its ground, or with `port` 1 what a `combine` takes in. Wiring into `to` null makes
 * `from` what the land is.
 */
export function connectLand(source: LandSource, from: string, to: string | null, port = 0): LandSource {
    if (to === null) return { ...source, output: from };
    if (landUpstream(source.steps, from).has(to)) throw new Error('that wire would make the steps read each other in a ring');
    const steps = source.steps.map((s) => (s.id !== to ? s : port === 1 && s.op === 'combine' ? { ...s, with: from } : { ...s, input: from }));
    // What the land ends as, wired into something, hands the end on to it.
    return rewired(source, steps, landOutputOf(source) === from ? to : landOutputOf(source));
}

/** Takes the wire out of step `to`'s `port`: its ground becomes flat ground of its own, or a combine takes nothing in. */
export function disconnectLand(source: LandSource, to: string, port = 0): LandSource {
    const steps = source.steps.map((s) => {
        if (s.id !== to) return s;
        if (port === 1 && s.op === 'combine') { const { with: _with, ...rest } = s; return rest as LandStep; }
        return { ...s, input: null };
    });
    return rewired(source, steps);
}

/** A step as it is written before it has a place in a graph. */
export type NewLandStep = LandStep extends infer S ? (S extends unknown ? Omit<S, 'id' | 'input' | 'salt'> : never) : never;

/** Adds a step wired to nothing: flat ground of its own until it is. */
export function addLandStep(source: LandSource, fields: NewLandStep): { source: LandSource; id: string } {
    const id = freshId(new Set(source.steps.map((s) => s.id!)), fields.op);
    const salt = Math.max(0, ...source.steps.map((s) => (s.salt ?? 0) + 1));
    const step = { ...fields, id, input: null, salt } as LandStep;
    return { source: rewired(source, [...source.steps, step]), id };
}

/** Removes a step; what read it reads what it read, so a chain closes over the gap. */
export function removeLandStep(source: LandSource, id: string): LandSource {
    const gone = source.steps.find((s) => s.id === id);
    if (!gone || source.steps.length === 1) return source;
    const instead = gone.input ?? null;
    const steps = source.steps.filter((s) => s.id !== id).map((s) => {
        const next = (s.input === id ? { ...s, input: instead } : s) as LandStep;
        if (next.op !== 'combine' || next.with !== id) return next;
        const { with: _with, ...rest } = next;
        return (instead === null ? rest : { ...rest, with: instead }) as LandStep;
    });
    const output = landOutputOf(source);
    return rewired(source, steps, output === id ? (instead ?? steps[steps.length - 1]!.id!) : output);
}

/**
 * The source a preview of step `id` bakes: that step and what it reads, at `resolution`, with nothing laid or stood on the
 * ground.
 */
export function landPreviewSource(source: LandSource, id: string, resolution: number): LandSource {
    const need = landUpstream(source.steps, id);
    const steps = orderLand(source.steps.filter((s) => need.has(s.id!)));
    const { layers: _layers, maps: _maps, tints: _tints, stands: _stands, plants: _plants, ...ground } = source;
    return { ...ground, resolution, steps, output: id };
}

/** Copies of the steps `ids` name, in the list's order: what a clipboard holds. */
export function copyLandSteps(source: LandSource, ids: readonly string[]): LandStep[] {
    return source.steps.filter((s) => ids.includes(s.id!)).map((s) => JSON.parse(JSON.stringify(s)) as LandStep);
}

/**
 * The source with `clip` put into it again under new ids, `dx` and `dy` from where they were. A wire between two of them joins
 * the copies; one from outside stays on the step it came from, where the source has it. A copy keeps its salt, so it makes the
 * ground its original makes.
 */
export function pasteLandSteps(source: LandSource, clip: readonly LandStep[], dx: number, dy: number): { source: LandSource; ids: string[] } {
    const taken = new Set(source.steps.map((s) => s.id!));
    const renamed = new Map<string, string>();
    for (const step of clip) {
        const id = freshId(taken, step.op);
        taken.add(id);
        renamed.set(step.id!, id);
    }
    const here = (from: string): string | undefined => renamed.get(from) ?? (source.steps.some((s) => s.id === from) ? from : undefined);
    const made = clip.map((step) => {
        const next = {
            ...(JSON.parse(JSON.stringify(step)) as LandStep), id: renamed.get(step.id!)!,
            input: typeof step.input === 'string' ? here(step.input) ?? null : null,
            x: (step.x ?? 0) + dx, y: (step.y ?? 0) + dy,
        } as LandStep;
        if (next.op !== 'combine' || next.with === undefined) return next;
        const other = here(next.with);
        if (other !== undefined) return { ...next, with: other };
        const { with: _with, ...rest } = next;
        return rest as LandStep;
    });
    return { source: rewired(source, [...source.steps, ...made]), ids: made.map((s) => s.id!) };
}

/** A circle or a closed outline a step holds, and the way to the object holding it. */
export type LandShape =
    | { kind: 'circle'; path: readonly (string | number)[]; at: Point2; radius: number }
    | { kind: 'outline'; path: readonly (string | number)[]; points: readonly Point2[] };

/** Every circle and outline of a step: its own, its `where`'s, and those of the `where`s under `not`. */
export function landShapesOf(step: LandStep): LandShape[] {
    const out: LandShape[] = [];
    const point = (v: unknown): v is Point2 => Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
    const circle = (held: unknown, path: (string | number)[]): void => {
        const c = held as { at?: unknown; radius?: unknown } | undefined;
        if (c && point(c.at) && typeof c.radius === 'number') out.push({ kind: 'circle', path, at: c.at, radius: c.radius });
    };
    const outline = (held: unknown, path: (string | number)[]): void => {
        const points = (held as { outline?: unknown } | undefined)?.outline;
        if (Array.isArray(points) && points.length >= 3 && points.every(point)) out.push({ kind: 'outline', path, points });
    };
    const where = (held: unknown, path: (string | number)[]): void => {
        const w = held as { within?: unknown; not?: unknown } | undefined;
        if (!w) return;
        circle(w.within, [...path, 'within']);
        outline(w, path);
        if (Array.isArray(w.not)) w.not.forEach((n, i) => where(n, [...path, 'not', i]));
        else where(w.not, [...path, 'not']);
    };
    circle(step, []);
    outline(step, []);
    where(step.where, ['where']);
    return out;
}

/** The step with a shape's `at`, `radius` or `outline` replaced, everything else as it was. */
export function withLandShape(step: LandStep, path: readonly (string | number)[], patch: { at?: Point2; radius?: number; outline?: readonly Point2[] }): LandStep {
    const put = (held: unknown, i: number): unknown => {
        if (i === path.length) return { ...(held as object), ...patch };
        const key = path[i]!;
        const copy = (Array.isArray(held) ? [...held] : { ...(held as object) }) as Record<string | number, unknown>;
        copy[key] = put(copy[key], i + 1);
        return copy;
    };
    return put(step, 0) as LandStep;
}
