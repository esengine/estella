import { defineComponent } from 'esengine';

export const Runner = defineComponent('StationRunner', { speed: 218 });
export const Enemy = defineComponent('StationEnemy', { hp: 1, speed: 50, radius: 11 });
export const Skater = defineComponent('StationSkater', { clock: 0.7, phase: 0, aimX: 0, aimY: 0 });
export const Bolt = defineComponent('StationBolt', { vx: 0, vy: 0, life: 0.8, damage: 1, focus: false });
export const Cell = defineComponent('PowerCell', { life: 14 });
export const Pulse = defineComponent('StationPulse', { life: 0.24 });
export const Refresh = defineComponent('StationRefresh', {});
export const Art = defineComponent('StationArt', { kind: '' });
export const Display = defineComponent('StationDisplay', { field: '' });
export const Control = defineComponent('StationControl', { action: '' });
export const Wave = defineComponent('StationWaves', { seconds: 75, batch: 25, interval: 1.2, cap: 400 });
export const Cue = defineComponent('StationCue', { kind: '' });
export const FeedbackEmitter = defineComponent('StationFeedbackEmitter', { kind: '' });
export const Meter = defineComponent('StationMeter', { kind: '', index: 0 });
export const CameraAnchor = defineComponent('StationCameraAnchor', {});
