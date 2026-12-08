import { Audio, AudioSource, defineSystem, EventReader, Query, Res } from 'esengine';
import { Cue } from './components';
import { SoundCue } from './run';

export const sound = defineSystem(
    [EventReader(SoundCue), Query(AudioSource, Cue), Res(Audio)],
    (events, sources, audio) => {
        // Several fixed ticks can run before the next presented frame.
        // Play each cue once so catch-up ticks don't stack identical voices.
        const pending = new Set<string>();
        for (const event of events) pending.add(event.kind);
        if (pending.size === 0) return;
        for (const [, source, cue] of sources) {
            if (source.enabled && source.clip && pending.has(cue.kind)) {
                audio.playSFX(source.clip, { volume: source.volume, pitch: source.pitch });
            }
        }
    },
    { name: 'TideSignalAudio' },
);
