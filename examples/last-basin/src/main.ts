import {
    addPlugin, addSystemToSchedule, Camera, defineSystem, GetWorld, Input, Mut, Playthrough,
    PresentedCameraView, Query, Res, ResMut, Schedule, Sprite, Text, Time, Transform, UIEvents,
    type World,
} from 'esengine';
import { loadTiledMap, parseTmjJson, Tilemaps } from 'esengine/tilemap';
import { Action, Basin, BUILD, Cursor, Effect, Label, Palette, Raider, Rules, Structure,
    newColony, type Colony, type Kind, type Tool } from './model';
import { CELL, CORE_X, CORE_Y, MAP_HEIGHT, MAP_WIDTH, cellIndex, plotCenter, tiledMap, walkable, within } from './terrain';
import { cleanEffects, colonyTick } from './combat';
import { rebuildRooms } from './life';

type Point = { screenX: number; screenY: number };

const TOOLS: Tool[] = ['wall', 'filter', 'turbine', 'sentry', 'salvage'];
const HOME = plotCenter(CORE_X, CORE_Y);
const MAX_SEED = 2147483647;
function randomSeed(previous: number): number {
    const seed = 1 + Math.floor(Math.random() * (MAX_SEED - 1));
    return seed >= previous ? seed + 1 : seed;
}
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function place(world: World, state: Colony, kind: Kind, x: number, y: number): void {
    const entity = world.spawn(BUILD[kind].name);
    world.insert(entity, Transform, { position: plotCenter(x, y) });
    world.insert(entity, Sprite, { texture: state.assets.get(kind), size: { x: CELL, y: CELL }, layer: 2 });
    world.insert(entity, Structure, { kind, x, y });
    state.plots.set(cellIndex(x, y), { kind, hp: BUILD[kind].hp, entity, powered: false, cooldown: 0 });
    state.revision++;
}

function buildMap(world: World, state: Colony): void {
    const terrain = parseTmjJson(tiledMap(state.seed, state.terrain, 'terrain.png'));
    const texture = state.assets.get('terrain');
    if (!terrain || !texture) return;
    state.arena = loadTiledMap(world, terrain, new Map([['terrain.png', texture]]))[0] ?? null;
    if (state.arena === null) return;
    for (let y = -3; y <= 3; y++) {
        for (let x = -4; x <= 4; x++) {
            if (x === -4 && y === 0) continue;
            if (Math.abs(x) === 4 || Math.abs(y) === 3) place(world, state, 'wall', CORE_X + x, CORE_Y + y);
        }
    }
    place(world, state, 'core', CORE_X, CORE_Y);
    place(world, state, 'filter', CORE_X + 2, CORE_Y + 1);
    place(world, state, 'turbine', CORE_X - 2, CORE_Y + 1);
    place(world, state, 'sentry', CORE_X + 1, CORE_Y - 1);
    rebuildRooms(state);
    state.phase = 'plan';
}

addPlugin({
    name: 'LastBasinFacts',
    build(app) {
        app.insertResource(Basin, newColony(1));
        app.insertResource(Playthrough, { facts: {} });
    },
});

const controls = defineSystem([
    Query(Rules), Query(Sprite, Palette), Query(Action), Query(Mut(Transform), Mut(Camera)), Query(Transform, Raider),
    Query(Effect), Res(Input), Res(UIEvents), Res(PresentedCameraView), Res(Time), ResMut(Basin), GetWorld(),
], (rules, palette, actions, cameras, raiders, traces, input, ui, presented, time, resource, world) => {
    const config = rules.single()?.[1];
    if (!config) return;
    let state = resource.get();
    const bindings = new Map<string, Point | undefined>();
    const clicks = ui.query('click');
    for (const [id, action] of actions) {
        const click = clicks.find(event => event.target === id);
        if (click) bindings.set(action.action, click.data as Point | undefined);
    }
    const first = state.phase === 'loading';
    const reroll = bindings.has('reroll') || input.isKeyPressed('KeyR');
    if (first || reroll) {
        if (state.arena !== null) world.despawn(state.arena);
        for (const plot of state.plots.values()) world.despawn(plot.entity);
        for (const [id] of raiders) world.despawn(id);
        for (const [id] of traces) world.despawn(id);
        const authoredSeed = Math.floor(config.seed);
        const seed = first && authoredSeed > 0 && authoredSeed <= MAX_SEED
            ? authoredSeed : randomSeed(first ? MAX_SEED : state.seed);
        state = newColony(seed);
        for (const [, sprite, source] of palette) state.assets.set(source.kind, sprite.texture);
        resource.set(state);
        buildMap(world, state);
        for (const [, transform, camera] of cameras) {
            transform.position = { ...HOME, z: 10 };
            camera.orthoSize = 315;
        }
        return;
    }

    const camera = cameras.single();
    if (camera) {
        const [, transform, view] = camera;
        const panX = Number(input.isKeyDown('KeyD') || input.isKeyDown('ArrowRight'))
            - Number(input.isKeyDown('KeyA') || input.isKeyDown('ArrowLeft'));
        const panY = Number(input.isKeyDown('KeyW') || input.isKeyDown('ArrowUp'))
            - Number(input.isKeyDown('KeyS') || input.isKeyDown('ArrowDown'));
        const pan = time.delta * view.orthoSize * 1.7;
        transform.position.x = clamp(transform.position.x + panX * pan, 180, MAP_WIDTH * CELL - 180);
        transform.position.y = clamp(transform.position.y + panY * pan, 180 - MAP_HEIGHT * CELL, -180);
        if (bindings.has('home') || input.isKeyPressed('KeyH')) transform.position = { ...HOME, z: 10 };
        const zoom = bindings.has('zoom-in') || input.isKeyPressed('Equal') ? -.24
            : bindings.has('zoom-out') || input.isKeyPressed('Minus') ? .24
                : clamp(input.getScrollDelta().y * .002, -.3, .3);
        if (zoom) view.orthoSize = clamp(view.orthoSize * Math.exp(zoom), 175, 1000);
    }
    for (const [i, tool] of TOOLS.entries()) {
        if (bindings.has(tool) || input.isKeyPressed(`Digit${i + 1}`)) state.selected = tool;
    }
    if (state.phase === 'plan' && (bindings.has('begin') || input.isKeyPressed('Space'))) {
        state.phase = 'day';
        state.timeLeft = config.daylight;
        state.message = 'Nightfall is coming. Prepare the defense.';
    }
    const click = bindings.get('terrain');
    if (!click || state.phase === 'lost' || state.phase === 'won') return;
    const point = presented.screenToWorld(click.screenX, click.screenY);
    if (!point) return;
    const x = Math.floor(point.x / CELL), y = Math.floor(-point.y / CELL);
    if (!within(x, y)) return;
    const index = cellIndex(x, y), plot = state.plots.get(index);
    if (state.selected === 'salvage') {
        if (!plot || plot.kind === 'core') return;
        world.despawn(plot.entity);
        state.plots.delete(index);
        state.scrap += Math.floor(BUILD[plot.kind].cost / 2);
        state.revision++;
        return;
    }
    const building = BUILD[state.selected];
    if (plot?.kind === state.selected) {
        const charge = Math.min(building.hp - plot.hp, 4, state.scrap);
        if (charge > 0) { plot.hp += charge; state.scrap -= charge; }
        return;
    }
    if (!walkable(state.terrain[index]) || plot) {
        state.message = 'Choose clear ground.';
        return;
    }
    for (const [, at, raider] of raiders) {
        if ((Math.floor(at.position.x / CELL) === x && Math.floor(-at.position.y / CELL) === y)
            || (raider.stepX === x && raider.stepY === y)) {
            state.message = 'Infected occupy this plot.';
            return;
        }
    }
    if (state.scrap < building.cost) {
        state.message = 'More salvage is needed.';
        return;
    }
    place(world, state, state.selected, x, y);
    state.scrap -= building.cost;
    state.placed++;
    state.message = state.selected === 'wall' ? 'Bulkhead installed.' : `${building.name} installed.`;
}, { name: 'LastBasinConstruction' });

const present = defineSystem([
    Query(Mut(Text), Label), Query(Mut(Sprite), Structure), Query(Mut(Transform), Mut(Sprite), Cursor),
    Query(Raider), Query(Camera, Transform), Res(PresentedCameraView), Res(Tilemaps), Res(Input), Res(Basin), ResMut(Playthrough),
], (labels, buildings, cursors, raiders, cameras, presented, tiles, input, state, report) => {
    if (state.phase === 'loading') return;
    const { selected } = state;
    for (const [, sprite, building] of buildings) {
        const plot = state.plots.get(cellIndex(building.x, building.y));
        if (!plot) continue;
        const damaged = Math.max(.49, plot.hp / BUILD[plot.kind].hp);
        const unpowered = BUILD[plot.kind].power > 0 && !plot.powered;
        sprite.color = unpowered ? { r: .6, g: .64, b: .67, a: 1 } : { r: 1, g: damaged, b: damaged, a: 1 };
    }
    const pointer = presented.pointerToWorld(input.mouseX, input.mouseY);
    if (pointer) {
        const x = Math.floor(pointer.x / CELL), y = Math.floor(-pointer.y / CELL);
        const inside = within(x, y);
        const tile = state.terrain[cellIndex(x, y)];
        for (const [, transform, sprite] of cursors) {
            transform.position = plotCenter(x, y);
            sprite.enabled = inside;
            sprite.color = walkable(tile) ? { r: .81, g: 1, b: .72, a: .30 } : { r: 1, g: .46, b: .34, a: .33 };
        }
    }
    const core = state.plots.get(cellIndex(CORE_X, CORE_Y));
    const clock = Math.ceil(state.timeLeft);
    const phase = state.phase === 'plan' ? 'PLAN THE SETTLEMENT'
        : state.phase === 'won' ? `${state.wave} NIGHTS SURVIVED`
            : state.phase === 'lost' ? 'SETTLEMENT LOST'
                : state.phase === 'day' ? `DAY ${state.wave + 1}   ${clock}s TO NIGHT`
                    : `NIGHT ${state.wave}   ${raiders.count()} INFECTED`;
    for (const [, text, label] of labels) {
        let value = text.content;
        if (label.field === 'air') value = `BREATHABLE AIR   ${Math.round(state.air * 100)}%`;
        if (label.field === 'power') value = `POWER   ${state.output} / ${state.demand}   |   BATTERY ${Math.floor(state.battery)}`;
        if (label.field === 'stock') value = `SALVAGE ${Math.floor(state.scrap)}   |   CREW ${state.crew}`;
        if (label.field === 'phase') value = phase;
        if (label.field === 'seed') value = `SEED ${state.seed}`;
        if (label.field === 'action') value = selected === 'salvage' ? 'SALVAGE SELECTED' : `${BUILD[selected].name.toUpperCase()}   ${BUILD[selected].cost} SALVAGE`;
        if (label.field === 'status') value = state.message;
        if (value !== text.content) text.content = value;
    }
    const active = cameras.single();
    const pos = active?.[2].position;
    const worldPoint = presented.worldToScreen(HOME.x, HOME.y);
    Object.assign(report.get().facts, {
        phase: state.phase, selected: state.selected, message: state.message, wave: state.wave, air: state.air, output: state.output, demand: state.demand,
        battery: state.battery, crew: state.crew, scrap: Math.floor(state.scrap), seed: state.seed,
        coreHP: core?.hp ?? 0, defeats: state.defeats, enemies: raiders.count(), placed: state.placed, shots: state.shots,
        terrainDigest: state.digest, nativeCoreTile: state.arena === null ? -1 : tiles.getTile(state.arena, CORE_X, CORE_Y),
        coreTile: state.terrain[cellIndex(CORE_X, CORE_Y)], viewX: pos?.x ?? 0, viewY: pos?.y ?? 0,
        zoom: active?.[1].orthoSize ?? 0, coreScreenX: worldPoint?.x ?? -1, coreScreenY: worldPoint?.y ?? -1,
    });
}, { name: 'LastBasinPresentation' });

addSystemToSchedule(Schedule.FixedUpdate, colonyTick);
addSystemToSchedule(Schedule.Update, controls);
addSystemToSchedule(Schedule.Update, present);
addSystemToSchedule(Schedule.Update, cleanEffects);
