// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TimelineSerializer.ts
 * @brief   Writes a TimelineAsset back to .estimeline JSON, the inverse of TimelineLoader.parseTimelineAsset.
 *
 * Field names and the wrapMode encoding mirror the loader exactly so parse(serialize(x)) round-trips.
 */

import { wrapModeToName, TrackType, TIMELINE_FORMAT_VERSION, type TimelineAsset, type Track } from './TimelineTypes';

function serializeTrack(track: Track): Record<string, unknown> {
    const base = {
        type: track.type, name: track.name, childPath: track.childPath,
        // Written only when set, so a timeline using none of them serializes unchanged.
        ...(track.muted ? { muted: true } : {}),
        ...(track.locked ? { locked: true } : {}),
        ...(track.group ? { group: track.group } : {}),
    };

    switch (track.type) {
        case TrackType.Property:
            return {
                ...base,
                component: track.component,
                channels: track.channels.map(ch => ({
                    property: ch.property,
                    ...(ch.muted ? { muted: true } : {}),
                    keyframes: ch.keyframes.map(kf => ({
                        time: kf.time,
                        value: kf.value,
                        inTangent: kf.inTangent,
                        outTangent: kf.outTangent,
                        ...(kf.interpolation ? { interpolation: kf.interpolation } : {}),
                    })),
                })),
            };
        case TrackType.Spine:
            return { ...base, clips: track.clips, blendIn: track.blendIn };
        case TrackType.SpriteAnim:
            return { ...base, clip: track.clip, startTime: track.startTime };
        case TrackType.Particle:
        case TrackType.Audio:
            return { ...base, events: track.events };
        case TrackType.Activation:
            return { ...base, ranges: track.ranges };
        case TrackType.Marker:
            return { ...base, markers: track.markers };
        case TrackType.CustomEvent:
            return { ...base, events: track.events };
        case TrackType.Camera:
            return { ...base, childPath: '', clips: track.clips };
        case TrackType.Sequence:
            return { ...base, childPath: '', clips: track.clips };
        case TrackType.Animation:
            return {
                ...base, hold: track.hold,
                ...(track.blend === 'additive' ? { blend: 'additive' } : {}),
                ...(track.rootMotion ? { rootMotion: true } : {}),
                ...(track.weight !== undefined && track.weight !== 1 ? { weight: track.weight } : {}),
                ...(track.mask ? { mask: track.mask } : {}),
                clips: track.clips,
            };
        case TrackType.CameraShake:
            return { ...base, shakes: track.shakes };
        case TrackType.Spawn:
            return { ...base, clips: track.clips };
        case TrackType.AnimFrames:
            // On-disk key is `animFrames` (matches the loader's read path).
            return { ...base, animFrames: track.frames };
        default:
            return base;
    }
}

/** The `.estimeline` document as a plain JSON-ready object. */
export function serializeTimelineAsset(asset: TimelineAsset): Record<string, unknown> {
    return {
        version: TIMELINE_FORMAT_VERSION,
        type: 'timeline',
        duration: asset.duration,
        wrapMode: wrapModeToName(asset.wrapMode),
        tracks: asset.tracks.map(serializeTrack),
    };
}

export function serializeTimelineToJson(asset: TimelineAsset, indent = 2): string {
    return JSON.stringify(serializeTimelineAsset(asset), null, indent);
}
