import { defineComponent, defineResource, type Entity, type TextureHandle } from 'esengine';
import { generateTerrain, terrainDigest } from './terrain';

export const Rules = defineComponent('BasinRules', { seed: 0, daylight: 18, waves: 3 });
export const Label = defineComponent('BasinLabel', { field: '' });
export const Action = defineComponent('BasinAction', { action: '' });
export const Palette = defineComponent('BasinPalette', { kind: '' });
export const Cursor = defineComponent('BasinCursor', {});
export const Raider = defineComponent('BasinRaider', { hp: 3, stepX: -1, stepY: -1, clock: 0 });
export const Effect = defineComponent('BasinEffect', { life: .15 });
export const Structure = defineComponent('BasinStructure', { x: 0, y: 0, kind: '' });

export const BUILD = {
    wall: { cost: 5, hp: 16, power: 0, name: 'Bulkhead' },
    filter: { cost: 14, hp: 8, power: 3, name: 'Air filter' },
    turbine: { cost: 17, hp: 10, power: 0, name: 'Wind turbine' },
    sentry: { cost: 21, hp: 9, power: 2, name: 'Sentry' },
    core: { cost: 0, hp: 22, power: 1, name: 'Shelter' },
};
export type Kind = keyof typeof BUILD;
export type Tool = Exclude<Kind, 'core'> | 'salvage';
export type Plot = { kind: Kind; hp: number; entity: Entity; powered: boolean; cooldown: number };
export type Room = { air: number; size: number; sealed: boolean; pumps: number };
export type Phase = 'loading' | 'plan' | 'day' | 'night' | 'won' | 'lost';

export function newColony(seed: number) {
    const terrain = generateTerrain(seed);
    return {
        seed, terrain, digest: terrainDigest(terrain), phase: 'loading' as Phase, selected: 'wall' as Tool,
        plots: new Map<number, Plot>(), assets: new Map<string, TextureHandle>(),
        rooms: [] as Room[], roomAt: new Int16Array(terrain.length),
        path: new Int32Array(terrain.length), revision: 0, mapped: -1,
        wave: 0, scrap: 85, timeLeft: 0, air: .12, output: 0, demand: 0, battery: 14,
        crew: 4, exposure: 0, combatClock: 0, lifeClock: 0, defeats: 0, placed: 0, shots: 0,
        message: 'Seal the breach on the west wall.',
        arena: null as Entity | null,
    };
}
export type Colony = ReturnType<typeof newColony>;
export const Basin = defineResource<Colony>(null!, 'LastBasin');
