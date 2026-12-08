import {
    addPlugin, addSystemToSchedule, defineSystem, Mut, Playthrough, Query,
    Res, ResMut, Schedule, Sprite, Storage, Text, Transform,
} from 'esengine';
import { chase, controls, director, skate } from './actors';
import { sound } from './audio';
import { bolts, damage, pickUp, pulse } from './combat';
import { Bolt, Cell, Display, Enemy, Runner, Wave } from './components';
import { BEST_KEY, Run } from './run';

addPlugin({
    name: 'TideSignalFacts',
    build(app) {
        app.insertResource(Playthrough, { facts: {} });
    },
});

const finish = defineSystem([ResMut(Run), Query(Wave)], (run, waves) => {
    const state = run.get();
    const config = waves.single()?.[1];
    if (!config || state.mode !== 'running') return;
    if (state.hp > 0 && state.elapsed < config.seconds) return;
    state.mode = state.hp <= 0 ? 'lost' : 'won';
    const score = Math.min(config.seconds, Math.floor(state.elapsed));
    if (score > (Storage.getNumber(BEST_KEY) ?? 0)) Storage.setNumber(BEST_KEY, score);
}, { name: 'TideSignalFinishRun' });

const hud = defineSystem([
    Query(Mut(Text), Display), Query(Bolt), Query(Enemy), Query(Cell), Query(Wave),
    Query(Transform, Mut(Sprite), Runner), Res(Run), ResMut(Playthrough),
], (labels, shots, enemies, cells, waves, players, state, playback) => {
    const config = waves.single()?.[1];
    if (!config) return;
    const runner = players.single();
    if (runner) {
        const [, transform, sprite] = runner;
        sprite.color.a = state.hurt > 0 && Math.floor(state.hurt * 18) % 2 === 1 ? 0.42 : 1;
        sprite.flipX = state.facingX < 0;
        Object.assign(playback.get().facts, {
            mode: state.mode, elapsed: state.elapsed, wave: state.wave, hp: state.hp,
            enemies: enemies.count(), bolts: shots.count(), cells: cells.count(), kills: state.kills,
            absorbed: state.absorbed, level: state.level, x: transform.position.x, y: transform.position.y,
            dashCooldown: state.dashCooldown, weapon: state.weapon,
            focusHits: state.focusHits, skaterDashes: state.skaterDashes,
        });
    }
    for (const [, text, label] of labels) {
        let value = text.content;
        switch (label.field) {
            case 'clock': value = `${Math.max(0, Math.ceil(config.seconds - state.elapsed))}s   /   WAVE ${state.wave}`; break;
            case 'health': value = `HULL ${Math.max(0, state.hp)}/8    KILLS ${state.kills}`; break;
            case 'charge': value = `VOLTAGE ${state.level}    CHARGE ${state.charge}/${2 + state.level}`; break;
            case 'weapon': value = state.weapon === 'spread' ? 'SPREAD / Q' : 'FOCUS / Q'; break;
            case 'status':
                value = state.mode === 'ready' ? 'SPACE / START TO DEPLOY'
                    : state.mode === 'won' ? 'BEACON ONLINE'
                        : state.mode === 'lost' ? 'HULL LOST · R TO RETRY'
                            : state.dashCooldown > 0 ? 'DASH RECHARGING' : 'DASH READY';
                break;
        }
        if (text.content !== value) text.content = value;
    }
}, { name: 'TideSignalHud' });

addSystemToSchedule(Schedule.Update, controls);
for (const system of [director, chase, skate, bolts, damage, pickUp, pulse, finish]) {
    addSystemToSchedule(Schedule.FixedUpdate, system);
}
addSystemToSchedule(Schedule.Update, hud);
addSystemToSchedule(Schedule.Update, sound);
