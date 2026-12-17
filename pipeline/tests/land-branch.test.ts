/**
 * A land shaped along more than one way: a step may work on the ground any earlier step left, and two grounds are made one.
 */
import { describe, expect, it } from 'vitest';
import { bakeLand, validateLandSource, type LandSource, type LandStep } from '../src/land';

const land = (steps: LandStep[], over: Partial<LandSource> = {}) => bakeLand({ version: 1, size: [1024, 1024], resolution: 129, steps, ...over });
const flat: LandStep = { id: 'flat', op: 'fill', height: 10 };
const west: LandStep = { id: 'west', op: 'hill', at: [-200, 0], radius: 150, height: 100 };
const east: LandStep = { id: 'east', op: 'hill', at: [200, 0], radius: 150, height: 60, input: 'flat' };
const at = (h: Float32Array, x: number, z: number): number => h[Math.round((z + 512) / 8) * 129 + Math.round((x + 512) / 8)]!;

describe('a branch', () => {
    it('works on the ground its input left and not on the step before it', () => {
        const h = land([flat, west, east]).heights;
        expect(at(h, 200, 0)).toBeCloseTo(70, 0);
        expect(at(h, -200, 0)).toBeCloseTo(10, 0);
    });

    it('starts from flat ground at 0 where its input is null', () => {
        const h = land([flat, { ...west, input: null }]).heights;
        expect(at(h, 0, 400)).toBe(0);
        expect(at(h, -200, 0)).toBeCloseTo(100, 0);
    });

    it('leaves a chain written without ids as it was', () => {
        const chain: LandStep[] = [{ op: 'fill', height: 10 }, { op: 'hill', at: [0, 0], radius: 150, height: 40 }];
        expect(land(chain).heights).toEqual(land([{ ...chain[0]!, id: 'a' }, { ...chain[1]!, input: 'a' }]).heights);
    });
});

describe('two grounds made one', () => {
    const both = (mode: 'max' | 'min' | 'add' | 'blend', over: object = {}): Float32Array => land([flat, west, east, { op: 'combine', input: 'west', with: 'east', mode, ...over }]).heights;

    it('takes the higher, the lower, the sum or a share', () => {
        expect(at(both('max'), 200, 0)).toBeCloseTo(70, 0);
        expect(at(both('max'), -200, 0)).toBeCloseTo(110, 0);
        expect(at(both('min'), -200, 0)).toBeCloseTo(10, 0);
        expect(at(both('add'), -200, 0)).toBeCloseTo(120, 0);
        expect(at(both('blend', { amount: 0.5 }), -200, 0)).toBeCloseTo(60, 0);
    });

    it('only where its `where` holds', () => {
        const h = both('max', { where: { within: { at: [0, 0], radius: 100 } } });
        expect(at(h, 200, 0)).toBeCloseTo(10, 0);
    });

    it('carries what erosion did on the ground that shows', () => {
        const baked = land([flat, west, { id: 'cut', op: 'wear', amount: 0.6 }, east, { op: 'combine', input: 'cut', with: 'east', mode: 'max' }]);
        expect(baked.shaped!.some((v) => v < 0)).toBe(true);
    });
});

describe('what a step may name', () => {
    const check = (steps: LandStep[]) => () => validateLandSource({ version: 1, size: [64, 64], resolution: 129, steps });

    it('is a step before it, by an id that is one step only', () => {
        expect(check([{ ...east }, flat])).toThrow(/not the id of a step before it/);
        expect(check([flat, { ...west, id: 'flat' }])).toThrow(/two steps have the id/);
        expect(check([flat, { op: 'combine', with: 'nowhere', mode: 'max' }])).toThrow(/`with` names/);
        expect(check([flat, { op: 'combine', with: 'flat', mode: 'mean' as 'max' }])).toThrow(/`mode` is/);
    });
});
