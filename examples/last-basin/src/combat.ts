import { Commands, defineSystem, Mut, q, Query, Res, ResMut, Sprite, Time, Transform } from 'esengine';
import { Basin, Effect, Raider, Rules } from './model';
import { lifeSupport } from './life';
import { CELL, CORE_X, CORE_Y, cellIndex, cellX, cellY, neighbors, plotCenter, within } from './terrain';

const RAID_SECONDS = 12;
const STEP_SECONDS = .24;

export const colonyTick = defineSystem([
    Query(Rules), Query(Mut(Transform), Mut(Raider)), Commands(), ResMut(Basin), Res(Time),
], (rules, raiders, commands, colony, time) => {
    const config = rules.single()?.[1];
    const state = colony.get();
    if (!config || state.phase === 'loading' || state.phase === 'lost' || state.phase === 'won') return;

    state.lifeClock += time.fixedDelta;
    if (state.lifeClock >= STEP_SECONDS) {
        lifeSupport(state, STEP_SECONDS);
        state.lifeClock -= STEP_SECONDS;
    }
    if (state.phase === 'plan') return;
    const core = state.plots.get(cellIndex(CORE_X, CORE_Y));
    if (!core || state.crew === 0) {
        state.phase = 'lost';
        state.message = core ? 'The last colonist was lost.' : 'The shelter has fallen.';
        return;
    }
    state.timeLeft = Math.max(0, state.timeLeft - time.fixedDelta);
    if (state.phase === 'day' && state.timeLeft === 0) {
        state.phase = 'night';
        state.wave++;
        state.timeLeft = RAID_SECONDS;
        state.message = 'Infected are approaching the shelter.';
        let spawned = 0;
        for (let ring = 14; ring <= 27 && spawned < 6 + state.wave * 5; ring += 3) {
            for (let i = 0; i < 32 && spawned < 6 + state.wave * 5; i++) {
                const angle = (i / 32 + state.wave * .117) * Math.PI * 2;
                const x = CORE_X + Math.round(Math.cos(angle) * ring);
                const y = CORE_Y + Math.round(Math.sin(angle) * ring);
                if (!within(x, y) || state.path[cellIndex(x, y)] >= 0x3fffffff) continue;
                commands.spawn('Infected')
                    .insert(Transform, { position: plotCenter(x, y) })
                    .insert(Sprite, { texture: state.assets.get('infected'), size: { x: 21, y: 21 }, layer: 4 })
                    .insert(Raider, { hp: state.wave >= 3 ? 4 : 3 });
                spawned++;
            }
        }
        return;
    }
    if (state.phase === 'night' && state.timeLeft === 0 && raiders.isEmpty()) {
        if (state.wave >= config.waves) {
            state.phase = 'won';
            state.message = 'The basin is still ours.';
        } else {
            state.phase = 'day';
            state.timeLeft = config.daylight;
            state.scrap += 13;
            state.message = 'Dawn. Repair and expand the colony.';
        }
        return;
    }
    if (state.phase !== 'night') return;

    state.combatClock += time.fixedDelta;
    const combatTick = state.combatClock >= STEP_SECONDS;
    if (combatTick) {
        state.combatClock -= STEP_SECONDS;
        const live = raiders.toArray();
        for (const [index, plot] of state.plots) {
            if (plot.kind !== 'sentry' || !plot.powered) continue;
            plot.cooldown -= STEP_SECONDS;
            if (plot.cooldown > 0) continue;
            const origin = plotCenter(cellX(index), cellY(index));
            let distance = (CELL * 8) ** 2;
            let target: typeof live[number] | undefined;
            for (const row of live) {
                if (row[2].hp <= 0) continue;
                const at = row[1].position;
                const d = (origin.x - at.x) ** 2 + (origin.y - at.y) ** 2;
                if (d >= distance) continue;
                distance = d;
                target = row;
            }
            if (!target) continue;
            plot.cooldown = .54;
            target[2].hp--;
            state.shots++;
            const at = target[1].position;
            commands.spawn('Tracer')
                .insert(Transform, {
                    position: { x: (origin.x + at.x) / 2, y: (origin.y + at.y) / 2, z: 0 },
                    rotation: q.fromEuler([0, 0, Math.atan2(at.y - origin.y, at.x - origin.x) * 180 / Math.PI]),
                })
                .insert(Sprite, { size: { x: Math.sqrt(distance), y: 1.6 }, color: { r: 1, g: .8, b: .45, a: .85 }, layer: 5 })
                .insert(Effect, {});
        }
        // Write-back of retained Mut rows lands at the end of the system. Both
        // sentries and movement use this same snapshot so a second query does
        // not read an old HP value for a raider killed this tick.
        for (const [id, transform, raider] of live) {
            raider.clock -= STEP_SECONDS;
            if (raider.hp <= 0) {
                state.defeats++;
                state.scrap += 1.2;
                commands.despawn(id);
                continue;
            }
            if (raider.stepX >= 0) continue;
            const x = Math.floor(transform.position.x / CELL);
            const y = Math.floor(-transform.position.y / CELL);
            const here = cellIndex(x, y);
            let best = state.path[here], next = here;
            for (const [nx, ny] of neighbors(x, y)) {
                if (!within(nx, ny)) continue;
                const cell = cellIndex(nx, ny);
                if (state.path[cell] < best) { best = state.path[cell]; next = cell; }
            }
            if (next === here) continue;
            const obstacle = state.plots.get(next);
            if (obstacle?.kind === 'wall' || obstacle?.kind === 'core') {
                if (raider.clock > 0) continue;
                raider.clock = .72;
                obstacle.hp -= .72;
                if (obstacle.hp <= 0) {
                    commands.despawn(obstacle.entity);
                    state.plots.delete(next);
                    state.revision++;
                }
            } else {
                raider.stepX = cellX(next);
                raider.stepY = cellY(next);
            }
        }
        return;
    }

    raiders.forEach((_id, transform, raider) => {
        if (raider.stepX < 0) return;
        const next = plotCenter(raider.stepX, raider.stepY);
        const at = transform.position;
        const dx = next.x - at.x, dy = next.y - at.y;
        const length = Math.hypot(dx, dy);
        const stride = (60 + state.wave * 9) * time.fixedDelta;
        if (length <= stride) {
            transform.position = next;
            raider.stepX = -1;
        } else {
            at.x += dx * stride / length;
            at.y += dy * stride / length;
        }
    });
}, { name: 'LastBasinSimulation' });

export const cleanEffects = defineSystem([Query(Mut(Effect)), Res(Time), Commands()], (effects, time, commands) => {
    for (const [id, effect] of effects) {
        effect.life -= time.delta;
        if (effect.life <= 0) commands.despawn(id);
    }
}, { name: 'LastBasinTracers' });
