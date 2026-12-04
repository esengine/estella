// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  weatherClock.ts
 * @brief Where a Weather and a TimeOfDay are at any moment of a run: functions of the time since the run began, not sums of frames.
 *
 * @details A run begins with the fields a component had then (`start`); `weatherAt` and `hourAt` answer for any `t` seconds into it, in any
 *          order, so a game can be shown at minute four without playing the three before, a cutscene can scrub, and the same `t` is the same
 *          sky on every machine. The rule is the one the weather always had: a transition in hand finishes over what is left of its duration,
 *          then each entry of the sequence holds for `hold` seconds and turns to the next over `duration`.
 */
import { meanWeatherWind, weatherPresetId, WEATHER_NONE } from './weather';

/** The fields of a Weather a run depends on. @experimental */
export interface WeatherStart {
    preset: number;
    target: number;
    progress: number;
    duration: number;
    sequence: string;
    hold: number;
}

/** Where a Weather is: the preset it is in, the one it is turning to (`WEATHER_NONE` when none) and how far. @experimental */
export interface WeatherMoment { preset: number; target: number; progress: number }

/** The preset a name or an id in a sequence stands for. */
export function presetOf(token: string): number | undefined {
    const trimmed = token.trim();
    if (trimmed === '') return undefined;
    const named = weatherPresetId(trimmed.toLowerCase());
    if (named !== undefined) return named;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
}

/** The presets a sequence names, in order; fewer than two is no sequence. */
export function sequenceOf(sequence: string): number[] {
    return sequence ? sequence.split(',').map(presetOf).filter((v): v is number => v !== undefined) : [];
}

function transitionTime(start: WeatherStart, duration: number): number {
    return (1 - Math.min(Math.max(start.progress, 0), 1)) * duration;
}

/**
 * Where a Weather that began as `start` is `t` seconds later.
 *
 * @experimental
 */
export function weatherAt(start: WeatherStart, t: number): WeatherMoment {
    const duration = Math.max(start.duration, 0.01);
    let preset = start.preset;
    let s = Math.max(t, 0);
    if (start.target !== WEATHER_NONE) {
        const left = transitionTime(start, duration);
        if (s < left) return { preset, target: start.target, progress: start.progress + s / duration };
        preset = start.target;
        s -= left;
    }
    const list = sequenceOf(start.sequence);
    if (list.length < 2) return { preset, target: WEATHER_NONE, progress: 0 };
    // Joins the sequence where the weather is: the first entry that is it, else the start (and keeps its own preset until the first turn).
    const at = Math.max(list.indexOf(preset), 0);
    const hold = Math.max(start.hold, 0);
    const period = hold + duration;
    const k = Math.floor(s / period);
    const within = s - k * period;
    const current = k === 0 ? preset : list[(at + k) % list.length]!;
    if (within < hold) return { preset: current, target: WEATHER_NONE, progress: 0 };
    return { preset: current, target: list[(at + k + 1) % list.length]!, progress: (within - hold) / duration };
}

/**
 * The hour of a TimeOfDay that began at `hour` and runs a day in `daySeconds` (0: a clock that stands still), `t` seconds later.
 *
 * @experimental
 */
export function hourAt(hour: number, daySeconds: number, t: number): number {
    if (!(daySeconds > 0)) return hour;
    const h = (hour + Math.max(t, 0) * 24 / daySeconds) % 24;
    return h < 0 ? h + 24 : h;
}

function turnWindSeconds(from: number, to: number, progress: number, seconds: number, duration: number): number {
    const held = Math.min(seconds, Math.max(-progress * duration, 0));
    const turning = seconds - held;
    const still = held * meanWeatherWind(from);
    if (turning === 0) return still;
    const begin = Math.max(progress, 0);
    const end = Math.min(begin + turning / duration, 1);
    return still + turning * meanWeatherWind(from, to, begin, end);
}

function segmentWindSeconds(from: number, to: number, seconds: number, hold: number, duration: number): number {
    const held = Math.min(seconds, hold);
    return held * meanWeatherWind(from) + turnWindSeconds(from, to, 0, seconds - held, duration);
}

/** The cumulative wind over the first `t` seconds of the current run. */
export function windSecondsAt(start: WeatherStart, t: number): number {
    if (!Number.isFinite(t) || t <= 0) return 0;
    const duration = Math.max(start.duration, 0.01);
    let remaining = t;
    let preset = start.preset;
    let sum = 0;
    if (start.target !== WEATHER_NONE) {
        const turn = Math.min(remaining, transitionTime(start, duration));
        sum += turnWindSeconds(preset, start.target, start.progress, turn, duration);
        remaining -= turn;
        if (remaining <= 0) return sum;
        preset = start.target;
    }

    const list = sequenceOf(start.sequence);
    if (list.length < 2) return sum + remaining * meanWeatherWind(preset);

    const hold = Math.max(start.hold, 0);
    const period = hold + duration;
    // Like weatherAt, start from the actual preset even when the sequence omits it.
    const next = (Math.max(list.indexOf(preset), 0) + 1) % list.length;
    const first = Math.min(remaining, period);
    sum += segmentWindSeconds(preset, list[next]!, first, hold, duration);
    remaining -= first;

    const cycleLength = period * list.length;
    const fullCycles = Math.floor(remaining / cycleLength);
    let tail = remaining % cycleLength;
    for (let i = 0; i < list.length && (fullCycles > 0 || tail > 0); i++) {
        const at = (next + i) % list.length;
        const from = list[at]!;
        // A complete turn averages its two endpoints, so across one cycle each preset contributes one period.
        sum += fullCycles * period * meanWeatherWind(from);
        const segment = Math.min(tail, period);
        sum += segmentWindSeconds(from, list[(at + 1) % list.length]!, segment, hold, duration);
        tail -= segment;
    }
    return sum;
}
