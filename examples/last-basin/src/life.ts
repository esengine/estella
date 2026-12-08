import { type Colony } from './model';
import { cellIndex, cellX, cellY, CORE_X, CORE_Y, neighbors, walkable, within } from './terrain';

const OUTSIDE = .12;

/** Flood-fill each room after a construction edit. The old cell-weighted air
 * survives subdivisions. Connecting a room to the exterior vents it. */
export function rebuildRooms(state: Colony): void {
    const oldAt = state.roomAt;
    const oldRooms = state.rooms;
    const next = new Int16Array(state.terrain.length).fill(-1);
    const queue = new Int32Array(next.length);
    const rooms: Colony['rooms'] = [];
    for (let start = 0; start < next.length; start++) {
        if (next[start] >= 0 || state.plots.get(start)?.kind === 'wall') continue;
        let count = 1, read = 0, air = 0, sealed = true;
        next[start] = rooms.length;
        queue[0] = start;
        while (read < count) {
            const cell = queue[read++];
            air += oldRooms[oldAt[cell]]?.air ?? OUTSIDE;
            for (const [x, y] of neighbors(cellX(cell), cellY(cell))) {
                if (!within(x, y)) {
                    sealed = false;
                    continue;
                }
                const to = cellIndex(x, y);
                if (next[to] >= 0 || state.plots.get(to)?.kind === 'wall') continue;
                next[to] = rooms.length;
                queue[count++] = to;
            }
        }
        rooms.push({ air: sealed ? air / count : OUTSIDE, size: count, sealed, pumps: 0 });
    }
    state.roomAt = next;
    state.rooms = rooms;

    // One flow field for every raider. Bulkheads cost more to cross than
    // ground, but are legal targets when they are the only approach.
    const cost = state.path;
    cost.fill(0x3fffffff);
    const core = cellIndex(CORE_X, CORE_Y);
    const work = [core];
    cost[core] = 0;
    for (let read = 0; read < work.length; read++) {
        const cell = work[read];
        const nextCost = cost[cell] + (state.plots.get(cell)?.kind === 'wall' ? 9 : 1);
        for (const [x, y] of neighbors(cellX(cell), cellY(cell))) {
            if (!within(x, y)) continue;
            const to = cellIndex(x, y);
            if (!walkable(state.terrain[to]) || cost[to] <= nextCost) continue;
            cost[to] = nextCost;
            work.push(to);
        }
    }
    state.mapped = state.revision;
}

export function lifeSupport(state: Colony, seconds: number): void {
    if (state.mapped !== state.revision) rebuildRooms(state);
    const night = state.phase === 'night';
    const generators = Array.from(state.plots.values()).filter(plot => plot.kind === 'turbine').length;
    state.output = generators * (night ? 4 : 8);
    state.demand = 0;
    let available = state.output + Math.min(6, state.battery / seconds);
    for (const kind of ['core', 'filter', 'sentry'] as const) {
        const draw = kind === 'core' ? 1 : kind === 'filter' ? 3 : 2;
        for (const plot of state.plots.values()) {
            if (plot.kind !== kind) continue;
            state.demand += draw;
            plot.powered = available >= draw;
            if (plot.powered) available -= draw;
        }
    }
    state.battery = Math.max(0, Math.min(24, state.battery + (available - Math.min(6, state.battery / seconds)) * seconds));
    for (const room of state.rooms) room.pumps = 0;
    for (const [cell, plot] of state.plots) {
        const room = state.rooms[state.roomAt[cell]];
        if (room && plot.kind === 'filter' && plot.powered) room.pumps++;
    }
    for (const room of state.rooms) {
        if (!room.sealed) continue;
        const replenished = Math.min(.45, room.pumps * 7 / room.size);
        room.air = Math.max(OUTSIDE, Math.min(1, room.air + (replenished - .029) * seconds));
    }
    state.air = state.rooms[state.roomAt[cellIndex(CORE_X, CORE_Y)]]?.air ?? OUTSIDE;
    if (state.phase === 'day' && state.air > .35) state.scrap += state.crew * .55 * seconds;
    if ((state.phase === 'day' || night) && state.air < .32) {
        state.exposure += seconds;
        if (state.exposure >= 11) {
            state.crew = Math.max(0, state.crew - 1);
            state.exposure = 0;
            state.message = 'A colonist was lost to the fumes.';
        }
    } else state.exposure = Math.max(0, state.exposure - seconds);
}
