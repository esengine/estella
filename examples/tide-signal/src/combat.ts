import {
    Commands, defineSystem, EventReader, EventWriter, Mut, Query,
    Res, ResMut, Sprite, Time, Transform, type Entity,
} from 'esengine';
import { Art, Bolt, Cell, Enemy, Pulse, Refresh, Runner } from './components';
import { Hit, Run } from './run';

type Target = { id: Entity; x: number; y: number; radius: number };
const CELL_SIZE = 48;
const col = (n: number) => Math.floor(n / CELL_SIZE);
const key = (x: number, y: number) => x + y * 1024;

export const bolts = defineSystem([
    Query(Transform, Runner), Query(Transform, Enemy), Query(Mut(Transform), Mut(Bolt)), Query(Sprite, Art),
    Commands(), ResMut(Run), Res(Time), EventWriter(Hit),
], (players, enemies, shots, art, commands, run, time, hits) => {
    const state = run.get();
    const player = players.single()?.[1].position;
    if (!player || state.mode !== 'running') return;

    const grid = new Map<number, Target[]>();
    const aim: { nearest?: Target; distance: number; touching: boolean } = {
        distance: Infinity, touching: false,
    };
    enemies.forEach((id, transform, enemy) => {
        const { x, y } = transform.position;
        const target = { id, x, y, radius: enemy.radius };
        const cell = key(col(x), col(y));
        const bucket = grid.get(cell);
        if (bucket) bucket.push(target);
        else grid.set(cell, [target]);
        const distance = (player.x - x) ** 2 + (player.y - y) ** 2;
        if (distance < (enemy.radius + 10) ** 2) aim.touching = true;
        if (state.burst && distance < 112 ** 2) hits.send({ target: id, damage: 3 });
        if (distance < aim.distance) {
            aim.distance = distance;
            aim.nearest = target;
        }
    });

    const { nearest, touching } = aim;
    if (touching && state.hurt <= 0 && state.dash <= 0) {
        state.hp -= 1;
        state.hurt = 1.35;
    }
    if (state.burst) {
        const texture = art.toArray().find(([, , asset]) => asset.kind === 'pulse')?.[1].texture;
        commands.spawn()
            .insert(Transform, { position: { ...player } })
            .insert(Sprite, { size: { x: 46, y: 46 }, layer: 7, texture })
            .insert(Pulse, {})
            .insert(Refresh, {});
    }
    state.shot -= time.fixedDelta;
    if (nearest && state.shot <= 0) {
        const angle = Math.atan2(nearest.y - player.y, nearest.x - player.x);
        const count = Math.min(state.level + 1, 13);
        for (let i = 0; i < count; i++) {
            const spread = angle + (i - (count - 1) / 2) * 0.20;
            commands.spawn()
                .insert(Transform, { position: { x: player.x, y: player.y, z: 0 } })
                .insert(Sprite, { size: { x: 8, y: 8 }, color: { r: 0.99, g: 0.83, b: 0.49, a: 1 }, layer: 6 })
                .insert(Bolt, { vx: Math.cos(spread) * 465, vy: Math.sin(spread) * 465, life: 1.15 })
                .insert(Refresh, {});
        }
        state.shot = Math.max(0.095, 0.23 - state.level * 0.016);
    }

    shots.forEach((entity, transform, bolt) => {
        bolt.life -= time.fixedDelta;
        if (bolt.life <= 0) {
            commands.despawn(entity);
            return;
        }
        const position = transform.position;
        position.x += bolt.vx * time.fixedDelta;
        position.y += bolt.vy * time.fixedDelta;
        let target: Target | undefined;
        let distance = Infinity;
        const gx = col(position.x), gy = col(position.y);
        for (let y = gy - 1; y <= gy + 1; y++) {
            for (let x = gx - 1; x <= gx + 1; x++) {
                const bucket = grid.get(key(x, y));
                if (!bucket) continue;
                for (const candidate of bucket) {
                    const d = (position.x - candidate.x) ** 2 + (position.y - candidate.y) ** 2;
                    if (d <= (candidate.radius + 4) ** 2 && d < distance) {
                        target = candidate;
                        distance = d;
                    }
                }
            }
        }
        if (target) {
            hits.send({ target: target.id, damage: 1 });
            commands.despawn(entity);
        }
    });
}, { name: 'TideSignalAutoAimAndBolts' });

export const damage = defineSystem([
    EventReader(Hit), Query(Transform, Mut(Enemy)), Query(Sprite, Art), Commands(), ResMut(Run),
], (hits, enemies, art, commands, run) => {
    const state = run.get();
    if (state.mode !== 'running') return;
    const damageByEntity = new Map<Entity, number>();
    for (const hit of hits) damageByEntity.set(hit.target, (damageByEntity.get(hit.target) ?? 0) + hit.damage);
    if (damageByEntity.size === 0) return;
    const texture = art.toArray().find(([, , asset]) => asset.kind === 'cell')?.[1].texture;
    for (const [entity, transform, enemy] of enemies) {
        const damage = damageByEntity.get(entity);
        if (!damage) continue;
        enemy.hp -= damage;
        if (enemy.hp > 0) continue;
        commands.despawn(entity);
        state.kills += 1;
        if (state.kills % 3 !== 0) continue;
        commands.spawn()
            .insert(Transform, { position: { ...transform.position } })
            .insert(Sprite, { size: { x: 19, y: 19 }, layer: 3, texture })
            .insert(Cell, {})
            .insert(Refresh, {});
    }
}, { name: 'TideSignalDamageAndLoot' });

export const pickUp = defineSystem([
    Query(Transform, Runner), Query(Mut(Transform), Mut(Cell)),
    Commands(), ResMut(Run), Res(Time),
], (players, cells, commands, run, time) => {
    const state = run.get();
    const player = players.single()?.[1].position;
    if (!player || state.mode !== 'running') return;
    for (const [entity, transform, cell] of cells) {
        cell.life -= time.fixedDelta;
        const { x, y } = transform.position;
        const distance = Math.hypot(player.x - x, player.y - y);
        if (distance < 17) {
            commands.despawn(entity);
            state.absorbed += 1;
            state.charge += 1;
            if (state.charge >= 2 + state.level) {
                state.level = Math.min(12, state.level + 1);
                state.charge = 0;
                state.hp = Math.min(8, state.hp + 1);
            }
        } else if (cell.life <= 0) {
            commands.despawn(entity);
        } else if (distance < 95 + state.level * 4) {
            const pull = Math.min(1, 300 * time.fixedDelta / distance);
            transform.position.x += (player.x - x) * pull;
            transform.position.y += (player.y - y) * pull;
        }
    }
}, { name: 'TideSignalCellMagnet' });

export const pulse = defineSystem([
    Query(Mut(Transform), Mut(Sprite), Mut(Pulse)), Commands(), Res(Run), Res(Time),
], (effects, commands, state, time) => {
    if (state.mode !== 'running') return;
    for (const [entity, transform, sprite, effect] of effects) {
        effect.life -= time.fixedDelta;
        if (effect.life <= 0) {
            commands.despawn(entity);
            continue;
        }
        const rise = 1 - effect.life / 0.24;
        transform.scale.x = transform.scale.y = 1 + rise * 3;
        sprite.color.a = 1 - rise;
    }
}, { name: 'TideSignalPulse' });