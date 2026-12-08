import { defineEvent, defineResource, type Entity } from 'esengine';

export const ARENA = { left: -426, right: 426, bottom: -205, top: 168 };
export const BEST_KEY = 'tide-signal.survival';
export const status = () => ({
    elapsed: 0, nextWave: 0.25, wave: 0, hp: 8, kills: 0, charge: 0, level: 1,
    weapon: 'spread' as 'spread' | 'focus', focusHits: 0, skaterDashes: 0,
    shot: 0, dash: 0, dashCooldown: 0, hurt: 0, absorbed: 0,
    dx: 0, dy: 0, facingX: 1, facingY: 0, dashQueued: false, burst: false, restart: false,
    mode: 'ready' as 'ready' | 'running' | 'lost' | 'won',
});
export const Run = defineResource(status(), 'TideSignalRun');
export const Hit = defineEvent('TideSignalHit', { target: 0 as Entity, damage: 1 });
export const SoundCue = defineEvent('TideSignalSoundCue', { kind: '' });
