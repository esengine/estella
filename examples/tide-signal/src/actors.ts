import {
    Commands, defineSystem, Input, InputMap, Axis2D, Keys2D, Virtual, Mut,
    Query, Res, ResMut, Sprite, Time, Transform, UIEvents, type TextureHandle,
} from 'esengine';
import { Art, Control, Enemy, Refresh, Runner, Wave } from './components';
import { ARENA, Run, status } from './run';

const movement = new InputMap({
    Move: Axis2D(Keys2D('KeyW', 'KeyS', 'KeyA', 'KeyD'),
        Keys2D('ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'), Virtual('move')),
});

export const controls = defineSystem([
    Res(Input), Res(UIEvents), Query(Control), ResMut(Run),
], (input, events, buttons, run) => {
    const state = run.get();
    const clicks = events.query('click');
    const clicked = new Set<string>();
    for (const [entity, control] of buttons) {
        if (clicks.some(click => click.target === entity)) clicked.add(control.action);
    }
    movement.evaluate(input);
    const move = movement.axis2d('Move');
    state.dx = move.x;
    state.dy = move.y;
    const activate = input.isKeyPressed('Space') || clicked.has('dash');
    if (state.mode === 'ready' && (activate || input.isKeyDown('Space'))) state.mode = 'running';
    else if (activate && state.mode === 'running') state.dashQueued = true;
    if (input.isKeyPressed('KeyR') || clicked.has('restart')) state.restart = true;
}, { name: 'TideSignalControls' });

export const director = defineSystem([
    Query(Mut(Transform), Runner), Query(Wave), Query(Refresh), Query(Enemy),
    Query(Sprite, Art), Commands(), ResMut(Run), Res(Time),
], (players, waves, temporary, enemies, art, commands, run, time) => {
    const state = run.get();
    const config = waves.single()?.[1];
    if (!config) return;
    if (state.restart) {
        for (const [entity] of temporary) commands.despawn(entity);
        Object.assign(state, status());
        for (const [, tf] of players) tf.position = { x: 0, y: -12, z: 0 };
        return;
    }
    if (state.mode !== 'running') return;
    state.elapsed += time.fixedDelta;
    state.dashCooldown = Math.max(0, state.dashCooldown - time.fixedDelta);
    state.hurt = Math.max(0, state.hurt - time.fixedDelta);
    const length = Math.hypot(state.dx, state.dy);
    if (length > 0.1 && state.dash <= 0) {
        state.facingX = state.dx / length;
        state.facingY = state.dy / length;
    }
    state.burst = state.dashQueued && state.dashCooldown <= 0;
    if (state.burst) {
        state.dash = 0.16;
        state.dashCooldown = 1.15;
    }
    state.dashQueued = false;
    for (const [, tf, player] of players) {
        const speed = (state.dash > 0 ? player.speed * 3.3 : player.speed * Math.min(length, 1)) * time.fixedDelta;
        tf.position.x = Math.max(ARENA.left, Math.min(ARENA.right, tf.position.x + state.facingX * speed));
        tf.position.y = Math.max(ARENA.bottom, Math.min(ARENA.top, tf.position.y + state.facingY * speed));
    }
    state.dash = Math.max(0, state.dash - time.fixedDelta);
    if (state.elapsed < state.nextWave) return;
    state.nextWave += Math.max(0.35, config.interval);
    state.wave += 1;
    const howMany = Math.min(config.cap - enemies.count(), config.batch + Math.floor(Math.min(state.wave, 30) * 1.4));
    let scout = 0 as TextureHandle;
    let brute = scout;
    for (const [, sprite, template] of art) {
        if (template.kind === 'scout') scout = sprite.texture;
        if (template.kind === 'brute') brute = sprite.texture;
    }
    const runner = players.single()?.[1].position;
    for (let i = 0; i < howMany; i++) {
        const angle = (state.wave * 0.371 + i / howMany) * Math.PI * 2;
        let x = 411 * Math.cos(angle);
        let y = -19 + 189 * Math.sin(angle);
        if (runner && Math.hypot(x - runner.x, y - runner.y) < 115) {
            x = -x;
            y = -38 - y;
        }
        const heavy = (state.wave + i) % 9 === 0;
        const size = heavy ? 34 : 23;
        commands.spawn()
            .insert(Transform, { position: { x, y, z: 0 } })
            .insert(Sprite, { size: { x: size, y: size }, layer: 4, texture: heavy ? brute : scout })
            .insert(Enemy, { hp: heavy ? 3 : 1, speed: (heavy ? 32 : 46) + Math.min(state.wave, 25), radius: size * 0.4 })
            .insert(Refresh, {});
    }
}, { name: 'TideSignalWaveDirector' });

export const chase = defineSystem([
    Query(Transform, Runner), Query(Mut(Transform), Enemy), Res(Run), Res(Time),
], (players, enemies, state, time) => {
    const player = players.single()?.[1].position;
    if (!player || state.mode !== 'running') return;
    enemies.forEach((_entity, transform, enemy) => {
        const position = transform.position;
        const dx = player.x - position.x;
        const dy = player.y - position.y;
        const length = Math.hypot(dx, dy);
        if (length < enemy.radius * 0.65) return;
        const step = Math.min(length, enemy.speed * time.fixedDelta) / length;
        position.x += dx * step;
        position.y += dy * step;
    });
}, { name: 'TideSignalEnemyPursuit' });
