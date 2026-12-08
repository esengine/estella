// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  weatherSystem.ts
 * @brief Runs the scene's Weather and TimeOfDay: advances them, and puts them on the lights.
 *
 * @details Only the lights are written to — the effects are read from `currentWeather()` and `currentTimeOfDay()` by the
 *          volume system a step later, which is what lets the editor preview the post-process half of a weather or an hour
 *          without the scene's own lights being changed (and saved) by it. The lights are rewritten only in play mode, from
 *          the strengths they were authored with, and put back when the weather and the clock go. One system owns both
 *          because both scale the same lights: each from what the author set, neither from the other's last answer.
 */
import { defineSystem } from '../ecs/system';
import { Res, Time, type TimeData } from '../ecs/resource';
import { Query, Mut } from '../ecs/query';
import { GetWorld } from '../ecs/system';
import {
    Weather, TimeOfDay, Light, Parent, Transform,
    type WeatherData, type TimeOfDayData, type LightData, type TransformData,
} from '../ecs/component';
import { AudioSource, type AudioSourceData } from '../audio/AudioComponents';
import type { World } from '../ecs/world';
import type { Entity, Quat } from '../types';
import { isEditor, isPlayMode } from '../ecs/env';
import { blendWeather, setCurrentWeather, WeatherDrive, type WeatherState } from './weather';
import { hourAt, weatherAt, windSecondsAt, type WeatherMoment, type WeatherStart } from './weatherClock';
import { Material, materialDeclarationsRevision, setRuntimeMaterialUniform, type MaterialData } from '../render/material';
import { lightAimOf } from '../render/lightAim';
import { q } from '../math/quat';
import { advanceSkyClock, queueSkyClockSeek, resetSkyClock } from './skyClock';
import { timeOfDayAt, setCurrentTimeOfDay, timeScaleOfLight, TimeDrive, type TimeOfDayState } from './timeOfDay';
import { PostProcess, type PostProcessAPI } from './PostProcessAPI';
import { resolvedLightingSky } from './volumeSystem';

/** How much of its colour an ambient light loses under a wholly clouded sky: nearly all, the light of thick cloud being a cool white. */
export const SKY_GREYS = 0.85;

/** What a light was authored with, kept so a weather scales the author's number and never its own last answer. */
interface LightBase {
    intensity: number;
    color: { r: number; g: number; b: number; a: number };
    reflectionScale: number;
    reflectionSaturation: number;
    sourceAngle: number;
    shadowStrength: number;
    aimFollowedSun: boolean;
    bakedTint: { r: number; g: number; b: number; a: number };
    /** The aim the light had, once the clock has taken it. */
    rotation: { x: number; y: number; z: number; w: number } | null;
    applied: string;
}

const bases = new Map<Entity, LightBase>();

const WIND_UNIFORM = 'u_swayWind';
const blown = new Map<number, MaterialData>();
let appliedWind = 1;
let windDeclarations = -1;

/** Apply a temporary multiplier to both sprite and foliage materials. */
function applyMaterialWind(wind: number): void {
    if (wind === 1) {
        if (appliedWind === 1) return;
        for (const [handle, material] of blown) {
            if (Material.get(handle) === material) setRuntimeMaterialUniform(handle, WIND_UNIFORM, undefined);
        }
        blown.clear();
        appliedWind = 1;
        return;
    }
    const declarations = materialDeclarationsRevision();
    const refresh = appliedWind === 1 || declarations !== windDeclarations;
    if (refresh) {
        const active = new Set(Material.materialsDeclaring(WIND_UNIFORM));
        for (const [handle, material] of blown) {
            const same = Material.get(handle) === material;
            if (active.has(handle) && same) continue;
            blown.delete(handle);
            if (same) setRuntimeMaterialUniform(handle, WIND_UNIFORM, undefined);
        }
        for (const handle of active) {
            const material = Material.get(handle);
            if (material) blown.set(handle, material);
        }
    }
    if (refresh || wind !== appliedWind) {
        for (const handle of blown.keys()) setRuntimeMaterialUniform(handle, WIND_UNIFORM, wind);
        appliedWind = wind;
        windDeclarations = declarations;
    }
}

/** Seconds of play the weather and the clock have run: the game's own time, so a paused game stands and a slowed one slows. */
let sceneTime = 0;
/** A moment the clock is to be moved to before the next frame is worked out. */
let seekTo: number | null = null;
/**
 * Where each Weather's run began (its fields then, the clock then) and what this system last wrote to it: a field that differs from that
 * was set by something else (a script's weatherTo, a hand in the inspector), and a run begins again from it.
 */
const runs = new Map<Entity, { start: WeatherStart; t0: number; wrote: WeatherMoment }>();
/** The same for each TimeOfDay: the hour it began at, how long its day is, the clock then and the hour last written. */
const days = new Map<Entity, { hour: number; daySeconds: number; t0: number; wrote: number }>();

/**
 * Moves the scene clock to `t` seconds of play: from the next frame the weather, the hour and the clouds are where that moment has them,
 * worked out from the start of their runs rather than played up to.
 *
 * @experimental
 */
export function seekSceneClock(t: number): void {
    if (Number.isFinite(t)) seekTo = Math.max(t, 0);
}

/** Seconds of play the scene clock has run. @experimental */
export function sceneClock(): number {
    return sceneTime;
}

/** The volume a rain track was authored at, so the weather scales the author's number and not its own last answer. */
const soundBases = new Map<Entity, number>();

const LIGHT_DIRECTIONAL = 1;
const LIGHT_AMBIENT = 2;

function restoreLights(world: World): void {
    for (const [entity, base] of bases) {
        if (world.has(entity, Light)) {
            const data = world.get(entity, Light) as LightData;
            world.set(entity, Light, {
                ...data, intensity: base.intensity, color: { ...base.color },
                reflectionScale: base.reflectionScale, reflectionSaturation: base.reflectionSaturation,
                sourceAngle: base.sourceAngle, shadowStrength: base.shadowStrength, aimFollowedSun: base.aimFollowedSun,
                bakedTint: { ...base.bakedTint },
            });
        }
        if (base.rotation && world.has(entity, Transform)) {
            const t = world.get(entity, Transform) as TransformData;
            world.set(entity, Transform, { ...t, rotation: { ...base.rotation } });
        }
    }
    bases.clear();
}

/** The rotation that turns a thing facing -Z (a light) to face `f`: a turn about Y, then one about X. */
function aimQuaternion(f: [number, number, number]): Quat {
    const len = Math.hypot(f[0], f[1], f[2]) || 1;
    const yaw = Math.atan2(-f[0], -f[2]);
    const pitch = Math.asin(Math.min(Math.max(f[1] / len, -1), 1));
    return q.mul(q.axis('y', yaw), q.axis('x', pitch));
}

function aimClockSuns(world: World, suns: Set<Entity>, target: Quat): void {
    const hierarchy = [...suns].map(entity => {
        const ancestors: Entity[] = [];
        // Folders without a Transform pass their ancestors' transform through.
        for (let ancestor = world.tryGet(entity, Parent)?.entity;
            ancestor && world.valid(ancestor); ancestor = world.tryGet(ancestor, Parent)?.entity) {
            if (world.has(ancestor, Transform)) ancestors.push(ancestor);
        }
        return { entity, ancestors };
    });
    // Aim light parents before their descendants. Match the renderer's rotation-only clock light path:
    // a parent's nonuniform scale can shear the matrix, but cannot change the time of day's sun.
    hierarchy.sort((a, b) => a.ancestors.length - b.ancestors.length);
    for (const { entity, ancestors } of hierarchy) {
        const transform = world.get(entity, Transform);
        const base = bases.get(entity)!;
        base.rotation ??= { ...transform.rotation };
        let parent = q.create();
        for (const ancestor of ancestors) {
            parent = q.mul(q.normalize(world.get(ancestor, Transform).rotation), parent);
        }
        const local = q.mul(q.conjugate(parent), target);
        // Compare turns, including equivalent quaternion signs.
        if (Math.abs(q.dot(q.normalize(transform.rotation), local)) < 1 - 1e-10) {
            world.set(entity, Transform, { ...transform, rotation: local });
        }
    }
}

/** Prefer authored suns. Otherwise the first directional light capable of lighting the scene takes the clock's aim. */
function clockSuns(world: World, lights: Iterable<Entity>): Set<Entity> {
    const suns = new Set<Entity>();
    let fallback: Entity | null = null;
    for (const entity of lights) {
        const data = world.get(entity, Light) as LightData;
        // The previous hour or weather can temporarily send a working light to zero.
        const intensity = bases.get(entity)?.intensity ?? data.intensity;
        if (data.type !== LIGHT_DIRECTIONAL || !data.enabled || intensity <= 0 || !world.has(entity, Transform)) continue;
        fallback ??= entity;
        if (data.followEnvironmentSun || data.meshShadows) suns.add(entity);
    }
    if (suns.size === 0 && fallback !== null) suns.add(fallback);
    return suns;
}

/**
 * Whether the scene's key light already shines the way the clock says: the case in the editor when something other than the
 * clock (a script, a hand) has set the lights to the hour, and the effects that follow the sun should follow that light.
 */
function keyLightAgrees(world: World, time: TimeOfDayState): boolean {
    const entity = clockSuns(world, world.getEntitiesWithComponents([Light])).values().next().value;
    if (entity === undefined) return false;
    world.ensureTransformsComposed();
    const transform = world.get(entity, Transform);
    const f = lightAimOf(transform.worldRotation ?? transform.rotation);
    const l = time.lightDir;
    return -(f.x * l[0] + f.y * l[1] + f.z * l[2]) > 0.9985;
}

/** What is scaling the lights this frame: a weather, a time of day, either, both. */
export interface LightRig {
    weather: WeatherState | null;
    weatherDrive: number;
    time: TimeOfDayState | null;
    timeDrive: number;
    skyLightsScene: boolean;
}

/** Returns whether the clock has a scene light to aim. */
export function applyLights(world: World, rig: LightRig): boolean {
    const { weather, time } = rig;
    const lightsByWeather = !!weather && (rig.weatherDrive & WeatherDrive.Lights) !== 0;
    const reflectionsByWeather = !!weather && (rig.weatherDrive & WeatherDrive.Reflections) !== 0;
    const lightsByTime = !!time && (rig.timeDrive & TimeDrive.Lights) !== 0;
    const reflectionsByTime = !!time && (rig.timeDrive & TimeDrive.Reflections) !== 0;

    const lights = world.getEntitiesWithComponents([Light]);
    const suns = lightsByTime ? clockSuns(world, lights) : null;

    for (const entity of lights) {
        const data = world.get(entity, Light) as LightData;
        if (data.type !== LIGHT_DIRECTIONAL && data.type !== LIGHT_AMBIENT) continue;
        let base = bases.get(entity);
        if (!base) {
            base = {
                intensity: data.intensity, color: { ...data.color },
                reflectionScale: data.reflectionScale ?? 1, reflectionSaturation: data.reflectionSaturation ?? 1,
                sourceAngle: data.sourceAngle ?? 0, shadowStrength: data.shadowStrength ?? 1,
                aimFollowedSun: data.aimFollowedSun ?? false,
                bakedTint: { ...(data.bakedTint ?? { r: 1, g: 1, b: 1, a: 1 }) }, rotation: null,
                applied: '',
            };
            bases.set(entity, base);
        }
        const sun = data.type === LIGHT_DIRECTIONAL;
        const aimed = suns?.has(entity) ?? false;
        const wScale = lightsByWeather ? (sun ? weather!.sun : weather!.sky) : 1;
        // A directional light takes the clock's tint and intensity only when it also takes its aim.
        const byTime = lightsByTime && (!sun || aimed) ? timeScaleOfLight(time!, sun, rig.skyLightsScene && !data.environment) : null;
        const tScale = byTime ? byTime.scale : 1;
        const wTint: [number, number, number] = lightsByWeather && sun ? weather!.sunTint : [1, 1, 1];
        // Under cloud the sky's light is the cloud's, which is grey: an ambient light keeps as much of its colour as the sky is
        // clear (a blue one lighting a rainy scene, with the sun all but gone, turned the whole of it blue).
        const greyed = lightsByWeather && !sun ? Math.min(Math.max(weather!.overcast, 0), 1) * SKY_GREYS : 0;
        const tTint: [number, number, number] = byTime ? byTime.tint : [1, 1, 1];
        const reflections = !sun && (reflectionsByWeather || reflectionsByTime);
        const refl = (reflectionsByWeather ? weather!.reflection : 1) * (reflectionsByTime ? time!.reflection : 1);
        const reflSat = (reflectionsByWeather ? weather!.reflectionSaturation : 1) * (reflectionsByTime ? time!.reflectionSaturation : 1);
        // A bake holds one moment's light, so the ambient light's scale and tint are laid over it too.
        const bake = !sun && (lightsByWeather || lightsByTime);
        // The key is what the light would be told: nothing is written for a frame that would say the same again.
        const key = [
            wScale, tScale, wTint[0], wTint[1], wTint[2], tTint[0], tTint[1], tTint[2], reflections ? refl : 0, reflections ? reflSat : 0,
            lightsByWeather && sun ? weather!.shadowSoftness : 0, lightsByWeather && sun ? weather!.shadowStrength : 0,
            bake ? 1 : 0, aimed ? 1 : 0, greyed,
        ].map((v) => v.toFixed(5)).join(',');
        if (base.applied === key) continue;
        base.applied = key;
        const luma = 0.2126 * base.color.r + 0.7152 * base.color.g + 0.0722 * base.color.b;
        const own = { r: base.color.r + (luma - base.color.r) * greyed, g: base.color.g + (luma - base.color.g) * greyed, b: base.color.b + (luma - base.color.b) * greyed };
        const color = {
            r: own.r * wTint[0] * tTint[0], g: own.g * wTint[1] * tTint[1], b: own.b * wTint[2] * tTint[2], a: base.color.a,
        };
        // A sun's width in the sky is 0.53 degrees: softer shadows are a wider source, and a hard-edged light (0) gains the
        // difference too, so the setting always means something.
        const widen = lightsByWeather && sun ? Math.max(weather!.shadowSoftness - 1, 0) * 0.53 : 0;
        world.set(entity, Light, {
            ...data, intensity: base.intensity * wScale * tScale, color,
            sourceAngle: base.sourceAngle + widen,
            shadowStrength: lightsByWeather && sun ? Math.min(base.shadowStrength * weather!.shadowStrength, 1) : base.shadowStrength,
            reflectionScale: reflections ? base.reflectionScale * refl : base.reflectionScale,
            reflectionSaturation: reflections ? base.reflectionSaturation * reflSat : base.reflectionSaturation,
            aimFollowedSun: aimed ? true : base.aimFollowedSun,
            bakedTint: bake
                ? { r: base.bakedTint.r * wScale * tScale * tTint[0], g: base.bakedTint.g * wScale * tScale * tTint[1], b: base.bakedTint.b * wScale * tScale * tTint[2], a: 1 }
                : { ...base.bakedTint },
        });
        if (!aimed && base.rotation && world.has(entity, Transform)) {
            const t = world.get(entity, Transform) as TransformData;
            world.set(entity, Transform, { ...t, rotation: { ...base.rotation } });
            base.rotation = null;
        }
    }
    if (suns?.size) {
        const [x, y, z] = time!.lightDir;
        aimClockSuns(world, suns, aimQuaternion([-x, -y, -z]));
    }
    return (suns?.size ?? 0) > 0;
}

function restoreSound(world: World): void {
    for (const [entity, volume] of soundBases) {
        if (world.has(entity, AudioSource)) {
            const data = world.get(entity, AudioSource) as AudioSourceData;
            world.set(entity, AudioSource, { ...data, volume, playing: false });
        }
    }
    soundBases.clear();
}

/** The rain's track, loud as the weather is: raised while it rains at all, lowered when it stops. */
function applySound(world: World, source: number, state: WeatherState): void {
    const entity = source as Entity;
    if (!world.has(entity, AudioSource)) return;
    const data = world.get(entity, AudioSource) as AudioSourceData;
    let base = soundBases.get(entity);
    if (base === undefined) {
        base = data.volume;
        soundBases.set(entity, base);
    }
    const volume = base * Math.min(state.sound, 1.5);
    const playing = state.sound > 0.02;
    if (Math.abs(data.volume - volume) < 1e-4 && data.playing === playing) return;
    world.set(entity, AudioSource, { ...data, volume, playing, loop: true });
}

/** Puts a Weather where its run has it now, beginning a run from its fields when they were set by something else. */
function runWeather(entity: Entity, data: WeatherData, startTime: number): void {
    let run = runs.get(entity);
    if (!run || run.wrote.preset !== data.preset || run.wrote.target !== data.target || Math.abs(run.wrote.progress - data.progress) > 1e-9
        || run.start.duration !== data.duration || run.start.sequence !== data.sequence || run.start.hold !== data.hold) {
        run = {
            start: { preset: data.preset, target: data.target, progress: data.progress, duration: data.duration, sequence: data.sequence, hold: data.hold },
            t0: startTime, wrote: { preset: data.preset, target: data.target, progress: data.progress },
        };
        runs.set(entity, run);
    }
    const now = weatherAt(run.start, sceneTime - run.t0);
    data.preset = now.preset;
    data.target = now.target;
    data.progress = now.progress;
    run.wrote = now;
}

/** Puts a TimeOfDay at the hour its run has now, beginning a run when its hour or its day was set by something else. */
function runDay(entity: Entity, data: TimeOfDayData, startTime: number): void {
    let day = days.get(entity);
    if (!day || Math.abs(day.wrote - data.hour) > 1e-9 || day.daySeconds !== data.daySeconds) {
        day = { hour: data.hour, daySeconds: data.daySeconds, t0: startTime, wrote: data.hour };
        days.set(entity, day);
    }
    data.hour = hourAt(day.hour, day.daySeconds, sceneTime - day.t0);
    day.wrote = data.hour;
}

// system-access: the weather reads and writes the lights, the sound sources and the post-process volumes it drives, which no query names.
export const weatherSystem = defineSystem(
    [Query(Mut(Weather)), Query(Mut(TimeOfDay)), Res(Time), Res(PostProcess), GetWorld()],
    (weathers: Iterable<[Entity, WeatherData]>, times: Iterable<[Entity, TimeOfDayData]>, time: TimeData, postProcess: PostProcessAPI, world: World) => {
        let found: [Entity, WeatherData] | null = null;
        for (const entry of weathers) { found = entry; break; }
        let clock: [Entity, TimeOfDayData] | null = null;
        for (const entry of times) { clock = entry; break; }
        if (!found && !clock) {
            runs.clear();
            days.clear();
        }
        const playing = !isEditor() || isPlayMode();
        const previousTime = sceneTime;
        let sought = false;
        if (!playing) {
            // A run begins at play: the editor shows the fields as authored, and the next play starts from them.
            sceneTime = 0;
            runs.clear();
            days.clear();
        } else if (seekTo !== null) {
            sceneTime = seekTo;
            seekTo = null;
            sought = true;
        } else {
            sceneTime += time.delta;
        }
        // The authored state at startup belongs to time zero. A seek samples the runs at the destination.
        const runStart = sought || previousTime === 0 ? previousTime : sceneTime;

        let weatherState: WeatherState | null = null;
        let weatherDrive = 0;
        if (found) {
            const [entity, data] = found;
            if (playing) runWeather(entity, data, runStart);
            weatherState = blendWeather(data.preset, data.target, data.progress);
            weatherDrive = data.drive;
            setCurrentWeather(weatherState, data.drive);
        } else {
            setCurrentWeather(null);
        }

        let timeState: TimeOfDayState | null = null;
        let timeDrive = 0;
        if (clock) {
            const data = clock[1];
            if (playing) runDay(clock[0], data, runStart);
            timeState = timeOfDayAt(data.hour, data.latitude, data.declination, data.north);
            timeDrive = data.drive;
        }

        if (sought) {
            const run = found && (weatherDrive & WeatherDrive.Wind) ? runs.get(found[0]) : undefined;
            // The authored sky wind covers only the time reached before this weather run begins.
            const windTime = run && sceneTime > run.t0 ? run.t0 + windSecondsAt(run.start, sceneTime - run.t0) : sceneTime;
            queueSkyClockSeek(sceneTime, windTime);
        } else {
            advanceSkyClock(time.delta);
        }

        applyMaterialWind(weatherState && playing && (weatherDrive & WeatherDrive.Wind) ? weatherState.wind : 1);

        const lightWork = (weatherState !== null && (weatherDrive & (WeatherDrive.Lights | WeatherDrive.Reflections)) !== 0)
            || (timeState !== null && (timeDrive & (TimeDrive.Lights | TimeDrive.Reflections)) !== 0);
        let aimedByClock = false;
        if (playing && lightWork) {
            aimedByClock = applyLights(world, { weather: weatherState, weatherDrive, time: timeState, timeDrive, skyLightsScene: resolvedLightingSky(postProcess, false) !== null });
        } else if (bases.size > 0) restoreLights(world);
        const lightsApplied = playing ? aimedByClock : timeState !== null && keyLightAgrees(world, timeState);
        setCurrentTimeOfDay(timeState, timeDrive, lightsApplied);

        if (found && playing && (found[1].drive & WeatherDrive.Sound) && found[1].soundSource) applySound(world, found[1].soundSource, weatherState!);
        else if (soundBases.size > 0) restoreSound(world);
    },
    { name: 'WeatherSystem' }
);

/** Forgets what the system remembers: a device loss, a test, an app shut down. */
export function resetWeatherSystem(): void {
    bases.clear();
    soundBases.clear();
    applyMaterialWind(1);
    runs.clear();
    days.clear();
    sceneTime = 0;
    seekTo = null;
    setCurrentWeather(null);
    setCurrentTimeOfDay(null);
    resetSkyClock();
}
