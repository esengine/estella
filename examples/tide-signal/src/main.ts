import {
    addPlugin, addSystemToSchedule, Camera, defineSystem, Mut, Playthrough, Query,
    Res, ResMut, Schedule, Sprite, Storage, Text, Transform,
} from 'esengine';
import { chase, controls, director, skate } from './actors';
import { sound } from './audio';
import { bolts, damage, pickUp, pulse } from './combat';
import { effects, followAnchor, meters } from './feedback';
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
    Query(Transform, Mut(Sprite), Runner), Query(Transform, Camera), Res(Run), ResMut(Playthrough),
], (labels, shots, enemies, cells, waves, players, cameras, state, playback) => {
    const config = waves.single()?.[1];
    if (!config) return;
    const runner = players.single();
    const camera = cameras.single()?.[1].position;
    let sector = "CENTRAL RELAY";
    if (runner) {
        const [, transform, sprite] = runner;
        sprite.color.a = state.hurt > 0 && Math.floor(state.hurt * 18) % 2 === 1 ? 0.42 : 1;
        sprite.flipX = state.facingX < 0;
        const { x, y } = transform.position;
        sector = x > 490 ? 'EAST SWITCHYARD' : x < -490 ? 'WEST SERVICE DECK'
            : y > 330 ? 'NORTH BREAKWATER' : y < -330 ? 'SOUTH LANDING' : 'CENTRAL RELAY';
        Object.assign(playback.get().facts, {
            mode: state.mode, elapsed: state.elapsed, wave: state.wave, hp: state.hp,
            enemies: enemies.count(), bolts: shots.count(), cells: cells.count(), kills: state.kills,
            absorbed: state.absorbed, level: state.level, x: transform.position.x, y: transform.position.y,
            dashCooldown: state.dashCooldown, weapon: state.weapon,
            focusHits: state.focusHits, skaterDashes: state.skaterDashes, particles: state.particles, cameraX: camera?.x ?? 0, cameraY: camera?.y ?? 0, sector,
        });
    }
    const remains = Math.max(0, Math.ceil(config.seconds - state.elapsed));
    const clock = `${String(Math.floor(remains / 60)).padStart(2, '0')}:${String(remains % 60).padStart(2, '0')}`;
    for (const [, text, label] of labels) {
        let value = text.content;
        switch (label.field) {
            case 'clock': value = clock; break;
            case 'sector': value = sector; break;
            case 'wave': value = `WAVE ${String(state.wave).padStart(2, '0')}`; break;
            case 'health': value = `HULL  ${Math.max(0, state.hp)} / 8`; break;
            case 'kills': value = `ELIMINATIONS  ${state.kills}`; break;
            case 'charge': value = `VOLTAGE  ${state.level}      ${state.charge} / ${2 + state.level}`; break;
            case 'weapon': value = state.weapon === 'spread' ? 'SPREAD  [Q]' : 'FOCUS  [Q]'; break;
            case 'dash': value = state.mode === 'ready' ? 'DEPLOY'
                : state.dashCooldown > 0 ? 'RECHARGING' : 'DASH'; break;
            case 'banner':
                value = state.mode === 'ready' ? 'TIDE SIGNAL'
                    : state.mode === 'won' ? 'BEACON ONLINE'
                        : state.mode === 'lost' ? 'HULL LOST' : '';
                break;
            case 'status':
                value = state.mode === 'ready' ? 'SURVIVE UNTIL THE BEACON COMES ONLINE'
                    : state.mode === 'won' || state.mode === 'lost' ? 'R / RETRY FOR A NEW RUN' : '';
                break;
        }
        if (text.content !== value) text.content = value;
    }
}, { name: 'TideSignalHud' });

addSystemToSchedule(Schedule.Update, controls);
for (const system of [director, chase, skate, bolts, damage, pickUp, pulse, finish]) {
    addSystemToSchedule(Schedule.FixedUpdate, system);
}
addSystemToSchedule(Schedule.Update, followAnchor);
addSystemToSchedule(Schedule.Update, effects);
addSystemToSchedule(Schedule.Update, meters);
addSystemToSchedule(Schedule.Update, hud);
addSystemToSchedule(Schedule.Update, sound);
