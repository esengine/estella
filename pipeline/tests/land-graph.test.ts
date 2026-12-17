/**
 * A land's steps as a graph: every edit leaves a list the bake runs, ending in the step the land is.
 */
import { describe, expect, it } from 'vitest';
import {
    addLandStep, bakeLand, connectLand, copyLandSteps, pasteLandSteps, disconnectLand, explicitLand, landOutputOf, landPreviewSource, landUpstream, removeLandStep,
    landShapesOf, withLandShape, validateLandSource, type LandSource,
} from '../src/land';

const chain = (): LandSource => explicitLand({
    version: 1, size: [512, 512], resolution: 129,
    steps: [{ op: 'fill', height: 5 }, { op: 'noise', amplitude: 20, scale: 100 }, { op: 'wear', amount: 0.5 }],
});
const ids = (s: LandSource): string[] => s.steps.map((x) => x.id!);
const runs = (s: LandSource) => () => validateLandSource(s);

describe('a chain written out', () => {
    it('has an id on every step and every wire, and bakes to what it baked to', () => {
        const source = chain();
        expect(ids(source)).toEqual(['fill', 'noise', 'wear']);
        expect(source.steps.map((s) => s.input)).toEqual([null, 'fill', 'noise']);
        const plain: LandSource = { ...source, output: undefined, steps: source.steps.map(({ id: _id, input: _input, salt: _salt, ...rest }) => rest as LandSource['steps'][number]) };
        expect(bakeLand(source).heights).toEqual(bakeLand(plain).heights);
    });
});

describe('editing the graph', () => {
    it('adds a step on a way of its own without changing what the land is', () => {
        const added = addLandStep(chain(), { op: 'noise', amplitude: 8, scale: 40 });
        expect(added.id).toBe('noise2');
        expect(landOutputOf(added.source)).toBe('wear');
        expect(runs(added.source)).not.toThrow();
        expect(bakeLand(added.source).heights).toEqual(bakeLand(chain()).heights);
    });

    it('wires two ways into a combine and keeps the list in an order that runs', () => {
        let source = addLandStep(chain(), { op: 'noise', amplitude: 8, scale: 40 }).source;
        source = addLandStep(source, { op: 'combine', mode: 'max' }).source;
        source = connectLand(source, 'noise', 'combine', 0);
        source = connectLand(source, 'noise2', 'combine', 1);
        source = connectLand(source, 'combine', 'wear', 0);
        expect(runs(source)).not.toThrow();
        expect(landOutputOf(source)).toBe('wear');
        expect([...landUpstream(source.steps, 'wear')].sort()).toEqual(['combine', 'fill', 'noise', 'noise2', 'wear']);
    });

    it('refuses a ring', () => {
        expect(() => connectLand(chain(), 'wear', 'fill')).toThrow(/ring/);
    });

    it('closes a chain over a step taken out, and hands the end back', () => {
        const source = removeLandStep(chain(), 'noise');
        expect(source.steps.map((s) => s.input)).toEqual([null, 'fill']);
        expect(landOutputOf(removeLandStep(chain(), 'wear'))).toBe('noise');
    });

    it('cuts a wire, and makes another step the land', () => {
        expect(disconnectLand(chain(), 'wear').steps.find((s) => s.id === 'wear')!.input).toBeNull();
        const source = connectLand(chain(), 'noise', null);
        expect(landOutputOf(source)).toBe('noise');
        expect(runs(source)).not.toThrow();
        expect(bakeLand(source).heights).toEqual(bakeLand(landPreviewSource(chain(), 'noise', 129)).heights);
    });
});

describe('previewing one step', () => {
    it('bakes it and what it reads, and nothing after', () => {
        const preview = landPreviewSource(chain(), 'noise', 129);
        expect(ids(preview)).toEqual(['fill', 'noise']);
        expect(runs(preview)).not.toThrow();
    });

    it('takes a combine with nothing to merge as it stands', () => {
        let source = addLandStep(chain(), { op: 'combine', mode: 'max' }).source;
        source = connectLand(source, 'noise', 'combine', 0);
        const baked = bakeLand(landPreviewSource(source, 'combine', 129));
        expect(baked.report.warnings.join(' ')).toMatch(/nothing to merge/);
    });
});

describe('copy and paste', () => {
    it('puts the steps in again under new ids, wired among themselves and to what fed them', () => {
        const source = chain();
        const pasted = pasteLandSteps(source, copyLandSteps(source, ['noise', 'wear']), 40, 40);
        expect(pasted.ids).toEqual(['noise2', 'wear2']);
        const step = (id: string) => pasted.source.steps.find((s) => s.id === id)!;
        expect(step('noise2').input).toBe('fill');
        expect(step('wear2').input).toBe('noise2');
        expect(landOutputOf(pasted.source)).toBe('wear');
        expect(runs(pasted.source)).not.toThrow();
        // The copy makes the ground the original makes: it kept what draws its chance.
        expect(bakeLand(connectLand(pasted.source, 'wear2', null)).heights).toEqual(bakeLand(source).heights);
    });

    it('drops a wire from a step the source it is pasted into does not have', () => {
        const clip = copyLandSteps(chain(), ['wear']);
        const other = explicitLand({ version: 1, size: [512, 512], resolution: 129, steps: [{ id: 'base', op: 'fill', height: 0 }] });
        const pasted = pasteLandSteps(other, clip, 0, 0);
        expect(pasted.source.steps.find((s) => s.id === pasted.ids[0])!.input).toBeNull();
        expect(runs(pasted.source)).not.toThrow();
    });
});

describe('the circles and outlines of a step', () => {
    const step = {
        id: 'a', op: 'plateau', at: [1, 2], radius: 5, height: 1, edge: 1,
        where: { within: { at: [0, 0], radius: 10 }, not: [{ outline: [[0, 0], [1, 0], [0, 1]] }] },
    } as never;

    it('finds its own, its area and the areas taken out of it', () => {
        expect(landShapesOf(step).map((s) => [s.kind, s.path.join('.')])).toEqual([['circle', ''], ['circle', 'where.within'], ['outline', 'where.not.0']]);
    });

    it('writes one of them and leaves the rest', () => {
        const moved = withLandShape(step, ['where', 'not', 0], { outline: [[2, 2], [3, 2], [2, 3]] });
        const shapes = landShapesOf(moved);
        expect(shapes[2]).toMatchObject({ points: [[2, 2], [3, 2], [2, 3]] });
        expect(shapes.slice(0, 2)).toEqual(landShapesOf(step).slice(0, 2));
        expect(landShapesOf(step)[2]).toMatchObject({ points: [[0, 0], [1, 0], [0, 1]] });
    });
});
