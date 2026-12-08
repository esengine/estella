import { defineComponent } from 'esengine';

export const Runner = defineComponent('StationRunner', { speed: 218 });
export const Enemy = defineComponent('StationEnemy', { hp: 1, speed: 50, radius: 11 });
export const Bolt = defineComponent('StationBolt', { vx: 0, vy: 0, life: 0.8 });
export const Cell = defineComponent('PowerCell', { life: 14 });
export const Pulse = defineComponent('StationPulse', { life: 0.24 });
export const Refresh = defineComponent('StationRefresh', {});
export const Art = defineComponent('StationArt', { kind: '' });
export const Display = defineComponent('StationDisplay', { field: '' });
export const Control = defineComponent('StationControl', { action: '' });
export const Wave = defineComponent('StationWaves', { seconds: 75, batch: 25, interval: 1.2, cap: 400 });
