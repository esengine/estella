// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { PreparedPrefab } from '../prefab/preparedPrefab';
/** The `.estimeline` format version, both what the serializer stamps and what the loader migrates up to. */
export const TIMELINE_FORMAT_VERSION = '1.3';

export const WrapMode = {
    Once: 0,
    Loop: 1,
    PingPong: 2,
} as const;

export type WrapMode = (typeof WrapMode)[keyof typeof WrapMode];

// The one wrapMode to on-disk string table. Written as literals: a member read or computed key keeps the
// table in a package that never plays a timeline, as a bundler cannot tell it is pure.
const WRAP_MODE_BY_NAME: Record<string, WrapMode> = { once: 0, loop: 1, pingPong: 2 };

const WRAP_MODE_NAMES: Record<WrapMode, string> = { 0: 'once', 1: 'loop', 2: 'pingPong' };

/** Decode a serialized wrapMode string; unknown / missing → `Once`. */
export function wrapModeFromName(value: string | undefined): WrapMode {
    if (!value) return WrapMode.Once;
    return WRAP_MODE_BY_NAME[value] ?? WrapMode.Once;
}

/** Tells an override from a typo, which decoding to `Once` would make look deliberate. */
export function isWrapModeName(value: string | undefined): boolean {
    return !!value && value in WRAP_MODE_BY_NAME;
}

/** Inverse of {@link wrapModeFromName}. */
export function wrapModeToName(mode: WrapMode): string {
    return WRAP_MODE_NAMES[mode] ?? 'once';
}

export const TrackType = {
    Property: 'property',
    Spine: 'spine',
    SpriteAnim: 'spriteAnim',
    Audio: 'audio',
    Particle: 'particle',
    Activation: 'activation',
    Marker: 'marker',
    CustomEvent: 'customEvent',
    AnimFrames: 'animFrames',
    Camera: 'camera',
    Sequence: 'sequence',
    Animation: 'animation',
    Spawn: 'spawn',
    CameraShake: 'cameraShake',
} as const;

export type TrackType = (typeof TrackType)[keyof typeof TrackType];

// Re-exported, not restated: the particle system and the editor's curve view sample the same key shape.
import { InterpType, type Keyframe } from '../math/keyframes';
export { InterpType, type Keyframe };

export interface PropertyChannel {
    property: string;
    keyframes: Keyframe[];
    /** Left out of playback, as a muted track is. */
    muted?: boolean;
}

export interface TrackBase {
    type: TrackType;
    name: string;
    childPath: string;
    /** Left out of playback everywhere (the game, an animator state, the editor's preview). */
    muted?: boolean;
    /** Not editable in the Sequencer until unlocked. Playback ignores it. */
    locked?: boolean;
    /** The folder the Sequencer shows the track in; empty for none. */
    group?: string;
}

export interface PropertyTrack extends TrackBase {
    type: typeof TrackType.Property;
    component: string;
    channels: PropertyChannel[];
}

export interface SpineClip {
    start: number;
    duration: number;
    animation: string;
    loop: boolean;
    speed: number;
}

export interface SpineTrack extends TrackBase {
    type: typeof TrackType.Spine;
    clips: SpineClip[];
    blendIn: number;
}

export interface SpriteAnimTrack extends TrackBase {
    type: typeof TrackType.SpriteAnim;
    clip: string;
    startTime: number;
}

export interface ParticleTrack extends TrackBase {
    type: typeof TrackType.Particle;
    events: { time: number; action: 'play' | 'stop' | 'reset' }[];
}

/**
 * A sound on an audio track. Without a `duration` it fires once as the playhead crosses `time`; with one it is a
 * clip, heard while the playhead is inside it and joined at the right place when the playhead lands inside.
 */
export interface AudioEvent {
    time: number;
    clip: string;
    volume: number;
    /** Seconds it is heard for; absent or 0, the whole sound once. */
    duration?: number;
    /** Seconds into the sound it starts from. */
    clipIn?: number;
    /** Seconds to rise from silence, and to fall back to it. */
    fadeIn?: number;
    fadeOut?: number;
    /** Repeat the sound to fill the clip. */
    loop?: boolean;
}

export interface AudioTrack extends TrackBase {
    type: typeof TrackType.Audio;
    events: AudioEvent[];
}

export interface ActivationRange {
    start: number;
    end: number;
}

export interface ActivationTrack extends TrackBase {
    type: typeof TrackType.Activation;
    ranges: ActivationRange[];
}

export interface Marker {
    time: number;
    name: string;
}

export interface MarkerTrack extends TrackBase {
    type: typeof TrackType.Marker;
    markers: Marker[];
}

export interface CustomEvent {
    time: number;
    name: string;
    payload: Record<string, unknown>;
    /**
     * Seconds the event stays open from `time`: a window (an attack's active frames) an animator reports while its
     * playhead is inside. The event is still posted once at `time`. Absent or 0, a moment only.
     */
    duration?: number;
}

export interface CustomEventTrack extends TrackBase {
    type: typeof TrackType.CustomEvent;
    events: CustomEvent[];
}

export interface AnimFrame {
    texture: string;
    duration?: number;
}

export interface AnimFramesTrack extends TrackBase {
    type: typeof TrackType.AnimFrames;
    frames: AnimFrame[];
}

/**
 * The camera that is the view for `duration` seconds from `start`. Touching shots cut; overlapping shots blend
 * over the overlap, the later one's `curve` (a BlendCurve) shaping its arrival.
 */
export interface CameraClip {
    start: number;
    duration: number;
    /** The camera entity, as a name path below the timeline's root, like every track's target. */
    camera: string;
    curve?: number;
}

/** The view over time. Not about any one object, so its `childPath` is always empty. */
export interface CameraTrack extends TrackBase {
    type: typeof TrackType.Camera;
    clips: CameraClip[];
}

/** Another timeline, played in a window of this one. */
export interface SequenceClip {
    start: number;
    duration: number;
    /** The `.estimeline` it plays, by asset ref. */
    timeline: string;
    /** Where the nested timeline's own name paths start, below this timeline's root ('' = the root itself). */
    root: string;
    speed: number;
    /** Repeat the nested timeline to fill `duration` instead of holding its last frame. */
    loop: boolean;
}

export interface SequenceTrack extends TrackBase {
    type: typeof TrackType.Sequence;
    clips: SequenceClip[];
}

/** A skeletal animation (an `.estimeline` of joint curves) played on the track's rig from `start` for `duration`. */
export interface AnimationClipItem {
    start: number;
    duration: number;
    /** The animation it plays, by asset ref. */
    clip: string;
    /** Seconds into the animation the clip starts from. */
    clipIn: number;
    speed: number;
    /** Repeat the animation to fill the clip instead of holding its last frame. */
    loop: boolean;
    /** Seconds to blend in and back out; where two clips overlap, the overlap is the crossfade instead. */
    easeIn: number;
    easeOut: number;
    /** What the clip plays before it starts, when it is the track's first; absent is none. */
    preExtrapolation?: AnimationExtrapolation;
    /** What the clip plays after it ends, until the next clip; absent is none. */
    postExtrapolation?: AnimationExtrapolation;
}

/**
 * How a clip fills time outside itself. `none` leaves the rig to its own animation; `continue` plays its animation
 * on, looping or holding as the clip's Loop says.
 */
export type AnimationExtrapolation = 'none' | 'hold' | 'loop' | 'pingPong' | 'continue';

/** How an animation track meets the tracks before it on the same rig: replacing their pose, or added as a layer. */
export type AnimationTrackBlend = 'override' | 'additive';

/**
 * Skeletal animation on one rig: clips blend into each other where they overlap, and over the rig's Animator
 * where they ease in or out.
 */
export interface AnimationTrack extends TrackBase {
    type: typeof TrackType.Animation;
    clips: AnimationClipItem[];
    /** Keep the last clip's final pose after it ends, instead of handing the rig back. */
    hold: boolean;
    /**
     * `override` (default) leans the earlier tracks' pose toward its own; `additive` adds what its clips move beyond
     * their first frame. The first track on a rig meets the rig's own animation.
     */
    blend?: AnimationTrackBlend;
    /** How much of the track there is, 0 to 1; absent is 1. */
    weight?: number;
    /** Moves the rig by its clips' root tracks instead of posing them; off, a root track poses the rig like any joint. */
    rootMotion?: boolean;
    /** Mask: subtrees below the rig the track may move, '' the whole rig. Absent moves all; empty moves nothing. */
    mask?: string[];
}

/** One instance of a spawn track: a prefab made for as long as the playhead is inside the clip. */
export interface SpawnClip {
    start: number;
    duration: number;
    /** The prefab it makes, by asset ref. */
    prefab: string;
    /** What the instance is called: the timeline's other tracks address it by this name, below the track's entity. */
    name: string;
}

/** Each clip makes its prefab under the track's entity while the playhead is inside it. */
export interface SpawnTrack extends TrackBase {
    type: typeof TrackType.Spawn;
    clips: SpawnClip[];
}

/** One shake of a camera shake track: a moment, and how hard. */
export interface CameraShakeItem {
    time: number;
    /** How hard, as a multiple of the impulse source's strength (or of the default shake): 1 as authored. */
    force: number;
}

/**
 * As the playhead crosses a shake, an impulse fires from the track's entity if it has a CameraImpulseSource,
 * felt by listening cameras by distance; otherwise the current view is shaken.
 */
export interface CameraShakeTrack extends TrackBase {
    type: typeof TrackType.CameraShake;
    shakes: CameraShakeItem[];
}

export type Track = PropertyTrack | SpineTrack | SpriteAnimTrack | ParticleTrack | AudioTrack | ActivationTrack | MarkerTrack | CustomEventTrack | AnimFramesTrack | CameraTrack | SequenceTrack | AnimationTrack | SpawnTrack | CameraShakeTrack;

export interface TimelineAsset {
    version: string;
    type: 'timeline';
    duration: number;
    wrapMode: WrapMode;
    tracks: Track[];
}

/** Distinct prefab references in authored clip order. */
export function timelineSpawnPrefabRefs(asset: TimelineAsset): Set<string> {
    const refs = new Set<string>();
    for (const track of asset.tracks) {
        if (track.type !== TrackType.Spawn) continue;
        for (const clip of track.clips) if (clip.prefab) refs.add(clip.prefab);
    }
    return refs;
}

/** The tracks and resolved resources owned by one publication of a `.estimeline`. */
export interface PublishedTimeline {
    asset: TimelineAsset;
    textureHandles: Map<string, number>;
    /** Atlas windows by authored frame reference, for images that share a page. */
    textureAtlases?: ReadonlyMap<string, import('../asset/Catalog').AtlasFrameInfo>;
    /** Spawn recipes prepared with this publication's import settings. */
    prefabs?: ReadonlyMap<string, PreparedPrefab>;
}

/**
 * The timeline without its muted tracks and channels. Every player reads through this, so a mute holds wherever
 * the timeline plays. Returns the asset itself when nothing is muted.
 */
export function playableTimeline(asset: TimelineAsset): TimelineAsset {
    let any = false;
    // A partial asset (a code registration without tracks) plays as it is.
    for (const t of asset.tracks ?? []) {
        if (t.muted || (t.type === TrackType.Property && t.channels.some((c) => c.muted))) { any = true; break; }
    }
    if (!any) return asset;
    const tracks: Track[] = [];
    for (const t of asset.tracks) {
        if (t.muted) continue;
        if (t.type === TrackType.Property && t.channels.some((c) => c.muted)) {
            const channels = t.channels.filter((c) => !c.muted);
            if (channels.length) tracks.push({ ...t, channels });
            continue;
        }
        tracks.push(t);
    }
    return { ...asset, tracks };
}
