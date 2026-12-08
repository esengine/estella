// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';
import { Light, Parent, Transform, type AnyComponentDef, type ComponentData } from '../src/ecs/component';
import type { Entity } from '../src/types';
import type { World } from '../src/ecs/world';
import { timeOfDayAt, TimeDrive } from '../src/postprocess/timeOfDay';
import { blendWeather, WEATHER_CLEAR, WEATHER_RAIN, WeatherDrive } from '../src/postprocess/weather';
import { applyLights, resetWeatherSystem, SKY_GREYS } from '../src/postprocess/weatherSystem';
import { q } from '../src/math/quat';
import { lightAimOf } from '../src/render/lightAim';

const SUN = 1 as Entity, SKY = 2 as Entity, LAMP = 3 as Entity;

const light = (over: Record<string, unknown>): ComponentData<typeof Light> => ({
    type: 2, enabled: true, intensity: 1, color: { r: 1, g: 1, b: 1, a: 1 }, reflectionScale: 1, reflectionSaturation: 1, sourceAngle: 0,
    shadowStrength: 1, aimFollowedSun: false, followEnvironmentSun: false, meshShadows: false, environment: 0,
    bakedTint: { r: 1, g: 1, b: 1, a: 1 }, ...over,
}) as unknown as ComponentData<typeof Light>;

const directionalPose = {
    position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, scale: { x: 1, y: 1, z: 1 },
} as ComponentData<typeof Transform>;

class Lights {
    private data = new Map<string, unknown>();
    constructor() {
        this.put(SUN, Light, light({ type: 1, intensity: 3, meshShadows: true }));
        this.put(SUN, Transform, directionalPose);
        this.put(SKY, Light, light({ intensity: 0.6, color: { r: 0.8, g: 0.88, b: 1, a: 1 } }));
        this.put(LAMP, Light, light({ intensity: 0.5, environment: 7 }));
    }
    private put<C extends AnyComponentDef>(e: Entity, c: C, data: ComponentData<C>): void { this.data.set(`${e}:${c._name}`, data); }
    getEntitiesWithComponents(): Entity[] { return [SUN, SKY, LAMP]; }
    has<C extends AnyComponentDef>(e: Entity, c: C): boolean { return this.data.has(`${e}:${c._name}`); }
    get<C extends AnyComponentDef>(e: Entity, c: C): ComponentData<C> { return structuredClone(this.data.get(`${e}:${c._name}`)) as ComponentData<C>; }
    tryGet<C extends AnyComponentDef>(e: Entity, c: C): ComponentData<C> | undefined { return this.get(e, c); }
    valid(e: Entity): boolean { return [...this.data.keys()].some(key => key.startsWith(`${e}:`)); }
    set<C extends AnyComponentDef>(e: Entity, c: C, data: ComponentData<C>): void { this.put(e, c, data); }
}

const at = (lights: Lights, hour: number, skyLightsScene: boolean) => {
    const time = timeOfDayAt(hour, 35, 10, 180);
    applyLights(lights as unknown as World, { weather: null, weatherDrive: 0, time, timeDrive: TimeDrive.All, skyLightsScene });
    return { time, sun: lights.get(SUN, Light), sky: lights.get(SKY, Light), lamp: lights.get(LAMP, Light) };
};

describe('the clock on a scene\'s lights', () => {
    beforeEach(() => resetWeatherSystem());

    it.each([{ enabled: false }, { intensity: 0 }])('aims a shining fallback past an inactive shadow light (%j)', inactive => {
        const lights = new Lights();
        lights.set(SUN, Light, light({ type: 1, meshShadows: true, ...inactive }));
        lights.set(SKY, Light, light({ type: 1 }));
        lights.set(SKY, Transform, directionalPose);

        const dusk = at(lights, 18, false);
        expect(dusk.sun.aimFollowedSun).toBe(false);
        expect(dusk.sky.aimFollowedSun).toBe(true);
        expect(lights.get(SKY, Transform).rotation).not.toEqual(directionalPose.rotation);
    });

    it('reassigns the clock aim and restores the fallback pose when the shadow light returns', () => {
        const lights = new Lights();
        lights.set(SUN, Light, light({ type: 1, enabled: false, meshShadows: true }));
        const fill = light({ type: 1, intensity: 0.7, color: { r: 1, g: 0.6, b: 0.3, a: 1 } });
        lights.set(SKY, Light, fill);
        lights.set(SKY, Transform, directionalPose);
        const fallback = at(lights, 18, false);
        expect(fallback.sky.aimFollowedSun).toBe(true);
        expect(fallback.sky.intensity).toBeCloseTo(fill.intensity * fallback.time.light, 6);

        lights.set(SUN, Light, { ...lights.get(SUN, Light), enabled: true });
        const dusk = at(lights, 18, false);
        expect(dusk.sun.aimFollowedSun).toBe(true);
        expect(dusk.sky.aimFollowedSun).toBe(false);
        expect(dusk.sky.intensity).toBe(fill.intensity);
        expect(dusk.sky.color).toEqual(fill.color);
        expect(lights.get(SKY, Transform).rotation).toEqual(directionalPose.rotation);
    });

    it('keeps an authored sun eligible when weather temporarily dims it to zero', () => {
        const lights = new Lights();
        const time = timeOfDayAt(18);
        const rig = { time, timeDrive: TimeDrive.All, skyLightsScene: false };
        const darkWeather = { ...blendWeather(WEATHER_CLEAR, WEATHER_CLEAR, 0), sun: 0 };
        expect(applyLights(lights as unknown as World, { ...rig, weather: darkWeather, weatherDrive: WeatherDrive.Lights })).toBe(true);
        expect(lights.get(SUN, Light).intensity).toBe(0);
        expect(at(lights, 17, false).sun.aimFollowedSun).toBe(true);
    });

    it('keeps the clock’s world aim when a parent turns and restores the authored local aim', () => {
        const lights = new Lights(), rig = 4 as Entity, folder = 5 as Entity;
        lights.set(SUN, Parent, { entity: folder });
        lights.set(folder, Parent, { entity: rig });
        const authored = q.axis('z', Math.PI / 6);
        lights.set(SUN, Transform, { ...directionalPose, rotation: authored });
        for (const angle of [Math.PI / 2, -Math.PI / 3]) {
            const parent = q.axis('x', angle);
            lights.set(rig, Transform, { ...directionalPose, rotation: parent, scale: { x: 1.7, y: 0.25, z: 3 } });
            const { time } = at(lights, 12, false);
            const aim = lightAimOf(q.mul(parent, lights.get(SUN, Transform).rotation));
            [aim.x, aim.y, aim.z].forEach((value, axis) => expect(value).toBeCloseTo(-time.lightDir[axis]!, 6));
        }
        applyLights(lights as unknown as World, { weather: blendWeather(WEATHER_CLEAR, WEATHER_CLEAR, 0), weatherDrive: WeatherDrive.Lights,
            time: null, timeDrive: 0, skyLightsScene: false });
        expect(lights.get(SUN, Transform).rotation).toEqual(authored);
    });

    it('aims a parent sun before its child even if the child is visited first', () => {
        const lights = new Lights();
        lights.set(SKY, Light, light({ type: 1, meshShadows: true }));
        lights.set(SKY, Transform, directionalPose);
        lights.set(SUN, Parent, { entity: SKY });
        const { time } = at(lights, 12, false);
        const parent = lights.get(SKY, Transform).rotation;
        const child = lights.get(SUN, Transform).rotation;
        for (const aim of [lightAimOf(parent), lightAimOf(q.mul(parent, child))]) {
            [aim.x, aim.y, aim.z].forEach((value, axis) => expect(value).toBeCloseTo(-time.lightDir[axis]!, 6));
        }
    });

    it('leaves an ambient light the sky lights at its authored strength and colour, at every hour', () => {
        const lights = new Lights();
        for (const hour of [12, 17.9, 18.4, 19.4, 0, 6]) {
            const now = at(lights, hour, true);
            expect(now.sky.intensity).toBeCloseTo(0.6, 6);
            expect(now.sky.color).toEqual({ r: 0.8, g: 0.88, b: 1, a: 1 });
            expect(now.sun.intensity).toBeCloseTo(3 * now.time.light, 6);
        }
    });

    it('scales an ambient light by the hour when the sky does not light the scene', () => {
        const lights = new Lights();
        const dusk = at(lights, 18.4, false);
        expect(dusk.time.sky).toBeLessThan(0.5);
        expect(dusk.sky.intensity).toBeCloseTo(0.6 * dusk.time.sky, 6);
        expect(dusk.sky.color.r).toBeCloseTo(0.8 * dusk.time.skyTint[0], 6);
    });

    it('still scales an ambient light with an environment of its own under a sky that lights the scene', () => {
        const lights = new Lights();
        const dusk = at(lights, 18.4, true);
        expect(dusk.lamp.intensity).toBeCloseTo(0.5 * dusk.time.sky, 6);
    });

    it('follows the sky being turned on and off while the game runs, with nothing left of the mode before', () => {
        const lights = new Lights();
        const scaled = at(lights, 18.4, false).sky.intensity;
        expect(at(lights, 18.4, true).sky.intensity).toBeCloseTo(0.6, 6);
        expect(at(lights, 18.4, false).sky.intensity).toBeCloseTo(scaled, 6);
        expect(at(lights, 18.4, true).sky.intensity).toBeCloseTo(0.6, 6);
        expect(at(lights, 18.4, true).sky.color).toEqual({ r: 0.8, g: 0.88, b: 1, a: 1 });
    });

    it('does not drift over days, in either mode', () => {
        for (const skyLightsScene of [true, false]) {
            resetWeatherSystem();
            const lights = new Lights();
            const first = new Map<number, [number, number]>();
            for (let step = 0; step < 24 * 4 * 5; step++) {
                const hour = (step % (24 * 4)) / 4;
                const now = at(lights, hour, skyLightsScene);
                const seen = first.get(hour);
                if (seen === undefined) first.set(hour, [now.sun.intensity, now.sky.intensity]);
                else {
                    expect(Math.abs(now.sun.intensity - seen[0])).toBeLessThan(1e-4);
                    expect(Math.abs(now.sky.intensity - seen[1])).toBeLessThan(1e-4);
                }
            }
        }
    });
});

describe('the light of the sky under cloud', () => {
    beforeEach(() => resetWeatherSystem());
    const under = (lights: Lights, weather: number) => {
        applyLights(lights as unknown as World, { weather: blendWeather(weather, weather, 0), weatherDrive: WeatherDrive.Lights, time: null, timeDrive: 0, skyLightsScene: false });
        return { sun: lights.get(SUN, Light), sky: lights.get(SKY, Light) };
    };

    it('keeps its colour under a clear sky', () => {
        const { sky } = under(new Lights(), WEATHER_CLEAR);
        expect(sky.color).toEqual({ r: 0.8, g: 0.88, b: 1, a: 1 });
    });

    it('goes grey as the sky clouds over, keeping its brightness, and comes back when it clears', () => {
        const lights = new Lights();
        const rain = blendWeather(WEATHER_RAIN, WEATHER_RAIN, 0);
        const { sky, sun } = under(lights, WEATHER_RAIN);
        const luma = 0.2126 * 0.8 + 0.7152 * 0.88 + 0.0722 * 1;
        const kept = 1 - rain.overcast * SKY_GREYS;
        expect(sky.color.r).toBeCloseTo(luma + (0.8 - luma) * kept, 6);
        expect(sky.color.b).toBeCloseTo(luma + (1 - luma) * kept, 6);
        // Greyer than it was, and no dimmer for it: the weather's own scale is what dims it.
        expect(sky.color.b - sky.color.r).toBeLessThan(0.06);
        expect(0.2126 * sky.color.r + 0.7152 * sky.color.g + 0.0722 * sky.color.b).toBeCloseTo(luma, 6);
        // The sun takes the weather's own tint and is not greyed.
        expect(sun.color.r).toBeCloseTo(rain.sunTint[0], 6);
        expect(under(lights, WEATHER_CLEAR).sky.color).toEqual({ r: 0.8, g: 0.88, b: 1, a: 1 });
    });
});
