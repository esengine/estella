// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    builtins.ts
 * @brief   Engine-provided AI actions/conditions — code-free glue from
 *          `.esfsm`/`.esbt` data to engine subsystems.
 *
 * Names are namespaced (`timeline.…`) and never overwrite one already registered, so game code wins regardless of
 * registration order. Everything here speaks through components, the channel game code and the editor use.
 */

import { aiRegistry, type AiContext } from './fsm/AiContext';
import type { AiAction, AiActionInput, AiCondition, AiParamDef, AiParamValue, AiTouches } from './fsm/registry';
import { TimelinePlayer } from '../timeline/TimelinePlayerComponent';
import { SpriteAnimator } from '../animation/SpriteAnimator';
import { AudioSource, SoundEventSource } from '../audio/AudioComponents';
import { triggerSoundEventSource, stopSoundEventSource } from '../audio/SoundEventSource';
import { setEntityProperty } from '../ecs/propertyPath';
import type { AnyComponentDef, ComponentData } from '../ecs/component';
import type { Entity } from '../types';

const TIMELINE: AiTouches = { reads: [TimelinePlayer._name], writes: [TimelinePlayer._name] };
const SPRITE_ANIM: AiTouches = { reads: [SpriteAnimator._name], writes: [SpriteAnimator._name] };
const AUDIO: AiTouches = { reads: [AudioSource._name], writes: [AudioSource._name] };
const SOUND_EVENT: AiTouches = { reads: [SoundEventSource._name] };
const CLIP_PARAM: readonly AiParamDef[] = [{ name: 'clip', type: 'string', tooltip: 'Leave empty to replay the current one' }];

/** Idempotent and safe after `aiRegistry.clear()`: each name registers only if absent. */
export function ensureBuiltinAiRegistrations(): void {
    action('timeline.play', ctx => {
        if (!ctx.has(TimelinePlayer)) return;
        const player = ctx.get(TimelinePlayer);
        if (player.playing) return;
        // Raising the flag on a finished clip replays it from the top (TimelineDrive.applyPlayerFlags).
        player.playing = true;
        ctx.set(TimelinePlayer, player);
    }, TIMELINE);

    action('timeline.pause', ctx => {
        if (!ctx.has(TimelinePlayer)) return;
        const player = ctx.get(TimelinePlayer);
        if (!player.playing) return;
        player.playing = false;
        ctx.set(TimelinePlayer, player);
    }, TIMELINE);

    // `!playing` matters on replay: the FSM raises `playing` and evaluates its transitions in the same tick, before
    // the timeline system has rewound the clip and cleared the stale latch.
    condition('timeline.finished', ctx => {
        if (!ctx.has(TimelinePlayer)) return false;
        const player = ctx.get(TimelinePlayer);
        return player.finished && !player.playing;
    }, { reads: [TimelinePlayer._name] });

    // Same-clip play while already playing is a no-op, so `onUpdate: spriteAnim.play` is safe.
    playVerb('spriteAnim.play', SpriteAnimator, SPRITE_ANIM, (sp, clip) => {
        const switching = !!clip && clip !== sp.clip;
        if (!switching && sp.playing) return false;
        if (switching) {
            sp.clip = clip;
            sp.currentFrame = 0;
            sp.frameTimer = 0;
            sp.finished = false;
        }
        // Raising the flag on a finished one-shot replays it from the top.
        sp.playing = true;
        return true;
    });

    // Unconditional rewind, to re-trigger a one-shot mid-flight.
    playVerb('spriteAnim.restart', SpriteAnimator, SPRITE_ANIM, (sp, clip) => {
        if (clip) sp.clip = clip;
        sp.currentFrame = 0;
        sp.frameTimer = 0;
        sp.finished = false;
        sp.playing = true;
        return true;
    });

    action('spriteAnim.stop', ctx => {
        if (!ctx.has(SpriteAnimator)) return;
        const sp = ctx.get(SpriteAnimator);
        if (!sp.playing) return;
        sp.playing = false;
        ctx.set(SpriteAnimator, sp);
    }, SPRITE_ANIM);

    condition('spriteAnim.finished', ctx => {
        if (!ctx.has(SpriteAnimator)) return false;
        const sp = ctx.get(SpriteAnimator);
        return sp.finished && !sp.playing;
    }, { reads: [SpriteAnimator._name] });

    playVerb('audio.play', AudioSource, AUDIO, (source, clip) => {
        const switching = !!clip && clip !== source.clip;
        if (switching) {
            source.clip = clip;
            source.finished = false;
        }
        // Same clip already sounding: `onUpdate: audio.play` must not machine-gun the voice. Another clip goes
        // through even mid-voice.
        if (!switching && source.playing) return false;
        source.playing = true;
        return true;
    });

    action('audio.stop', ctx => {
        if (!ctx.has(AudioSource)) return;
        const source = ctx.get(AudioSource);
        if (!source.playing) return;
        source.playing = false;
        ctx.set(AudioSource, source);
    }, AUDIO);

    action('soundEvent.trigger', ctx => { void triggerSoundEventSource(ctx.world, ctx.entity); }, SOUND_EVENT);
    action('soundEvent.stop', ctx => { stopSoundEventSource(ctx.world, ctx.entity); }, SOUND_EVENT);

    condition('audio.finished', ctx => {
        if (!ctx.has(AudioSource)) return false;
        const source = ctx.get(AudioSource);
        return source.finished && !source.playing;
    }, { reads: [AudioSource._name] });

    // Writes through the reflection writer with the addressing UIGear and Timeline tracks use ("Component.a.b").
    // `value` is parsed as JSON when it can be; a bare word stays a string.
    if (!aiRegistry.hasAction('property.set')) {
        aiRegistry.registerAction('property.set', {
            separator: '=',
            params: [
                { name: 'path', type: 'string', tooltip: 'Component.field, e.g. UIVisual.color.a' },
                { name: 'value', type: 'string' },
                // Trailing and empty by default, so a two-part reference round-trips unchanged.
                { name: 'entity', type: 'number', tooltip: 'Leave empty for this entity' },
            ],
            run: (ctx, _bb, _arg, params) => {
                const path = typeof params?.path === 'string' ? params.path.trim() : '';
                const raw = params?.value;
                if (!path || raw === undefined) return;
                const target = Number(params?.entity ?? 0) || (ctx.entity as number);
                setEntityProperty(ctx.world, target as Entity, path, parseValue(raw));
            },
            touches: input => {
                const path = pathOf(input);
                const component = path.split('.')[0];
                return component ? { writes: [component] } : { opaque: true };
            },
        });
    }
}

function pathOf(input: AiActionInput): string {
    const named = input.params?.path;
    if (typeof named === 'string') return named.trim();
    return (input.arg ?? '').split('=')[0].trim();
}

function parseValue(raw: AiParamValue): unknown {
    if (typeof raw !== 'string') return raw;
    try {
        return JSON.parse(raw.trim());
    } catch {
        return raw.trim();
    }
}

/** One declared optional `clip` parameter (an input pin in a graph); `edit` returns whether anything changed. */
function playVerb<C extends AnyComponentDef>(
    name: string,
    component: C,
    touches: AiTouches,
    edit: (data: ComponentData<C>, clip: string) => boolean,
): void {
    if (aiRegistry.hasAction(name)) return;
    aiRegistry.registerAction(name, {
        params: CLIP_PARAM,
        touches,
        run: (ctx, _bb, _arg, params) => {
            if (!ctx.has(component)) return;
            const data = ctx.get(component);
            if (edit(data, typeof params?.clip === 'string' ? params.clip.trim() : '')) {
                ctx.set(component, data);
            }
        },
    });
}

function action(name: string, fn: AiAction<AiContext>, touches?: AiTouches): void {
    if (!aiRegistry.hasAction(name)) aiRegistry.registerAction(name, { run: fn, touches });
}

function condition(name: string, fn: AiCondition<AiContext>, touches?: AiTouches): void {
    if (!aiRegistry.hasCondition(name)) aiRegistry.registerCondition(name, { check: fn, touches });
}
