import {
    Commands, defineSystem, Input, InputMap, Axis2D, Keys2D, Virtual, Mut,
    Query, Res, ResMut, Sprite, Time, Transform, UIEvents, type TextureHandle,
} from 'esengine';
import { Art, Control, Enemy, Refresh, Runner, Skater, Wave } from './components';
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
    if ((input.isKeyPressed('KeyQ') || clicked.has('weapon'))
        && (state.mode === 'ready' || state.mode === 'running')) {
        state.weapon = state.weapon === 'spread' ? 'focus' : 'spread';
    }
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
    let skater = scout;
    for (const [, sprite, template] of art) {
        if (template.kind === 'scout') scout = sprite.texture;
        if (template.kind === 'brute') brute = sprite.texture;
        if (template.kind === 'skater') skater = sprite.texture;
    }
    const runner = players.single()?.[1].position;
    const originX = runner?.x ?? 0;
    const originY = (runner?.y ?? -12) - 7;
    const keepInWorld = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
    for (let i = 0; i < howMany; i++) {
        const angle = (state.wave * 0.371 + i / howMany) * Math.PI * 2;
        const dx = 411 * Math.cos(angle);
        const dy = 189 * Math.sin(angle);
        let x = keepInWorld(originX + dx, ARENA.left, ARENA.right);
        let y = keepInWorld(originY + dy, ARENA.bottom, ARENA.top);
        if (Math.hypot(x - originX, y - originY) < 115) {
            x = keepInWorld(originX - dx, ARENA.left, ARENA.right);
            y = keepInWorld(originY - dy, ARENA.bottom, ARENA.top);
        }
        const heavy = (state.wave + i) % 9 === 0;
        const quick = !heavy && state.wave >= 4 && (state.wave + i) % 11 === 0;
        const size = heavy ? 34 : quick ? 29 : 23;
        const actor = commands.spawn()
            .insert(Transform, { position: { x, y, z: 0 } })
            .insert(Sprite, { size: { x: size, y: size }, layer: 4, texture: heavy ? brute : quick ? skater : scout })
            .insert(Enemy, { hp: heavy ? 3 : quick ? 2 : 1, speed: (heavy ? 32 : quick ? 36 : 46) + Math.min(state.wave, 25), radius: size * 0.4 })
            .insert(Refresh, {});
        if (quick) actor.insert(Skater, { clock: 0.6 + (i % 5) * 0.19 });
    }
}, { name: 'TideSignalWaveDirector' });

export const chase = defineSystem([
    Query(Transform, Runner), Query(Mut(Transform), Enemy).without(Skater), Res(Run), Res(Time),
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

export const skate = defineSystem([
    Query(Transform, Runner), Query(Mut(Transform), Mut(Sprite), Enemy, Mut(Skater)),
    ResMut(Run), Res(Time),
], (players, skaters, run, time) => {
    const player = players.single()?.[1].position;
    const state = run.get();
    if (!player || state.mode !== 'running') return;
    const dt = time.fixedDelta;
    skaters.forEach((_entity, transform, sprite, enemy, skater) => {
        const position = transform.position;
        const dx = player.x - position.x;
        const dy = player.y - position.y;
        const distance = Math.hypot(dx, dy);
        skater.clock -= dt;
        if (skater.phase === 0) {
            if (skater.clock <= 0 && distance > 30 && distance < 205) {
                skater.phase = 1;
                skater.clock = 0.40;
                skater.aimX = dx / distance;
                skater.aimY = dy / distance;
                sprite.color = { r: 1, g: 0.65, b: 0.62, a: 1 };
            } else if (distance > enemy.radius) {
                const step = Math.min(distance, enemy.speed * dt) / distance;
                position.x += dx * step;
                position.y += dy * step;
            }
            return;
        }
        if (skater.phase === 1 && skater.clock <= 0) {
            skater.phase = 2;
            skater.clock = 0.29;
            sprite.color = { r: 1, g: 1, b: 1, a: 1 };
            state.skaterDashes += 1;
        }
        if (skater.phase === 2) {
            const step = 310 * dt;
            position.x = Math.max(ARENA.left, Math.min(ARENA.right, position.x + skater.aimX * step));
            position.y = Math.max(ARENA.bottom, Math.min(ARENA.top, position.y + skater.aimY * step));
            if (skater.clock <= 0) {
                skater.phase = 0;
                skater.clock = 1.45;
            }
        }
    });
}, { name: 'TideSignalSkaters' });
