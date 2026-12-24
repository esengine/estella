// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    pathTraffic.ts
 * @brief   Things that move along paths in order, none nearer the one before it than a spacing: conveyor belts, queues.
 *
 * Nothing here runs per item: the engine is told when one comes or goes, and works out where each is from the clock, on the GPU for the
 * ones it draws. Who may put an item on a path, and what one is, is the game's.
 */
import { defineResource } from '../ecs/resource';
import { getComponent, MeshRenderer, RuntimeOnly, Transform, type MeshRendererData } from '../ecs/component';
import type { MeshInstancesData } from '../ecs/component.generated';
import type { World } from '../ecs/world';
import type { EngineApi } from '../ecs/bridge/engineApi';
import { worldUnitScale } from '../ecs/worldUnits';
import { q } from '../math/quat';
import { SplineCurve } from '../spline/curve';
import type { Color, Entity, Quat, Vec3 } from '../types';
import { log } from '../util/logger';
import { withScratch } from '../wasm/wasmScratch';
import type { CppRegistry } from '../wasm';

/** How a path is laid and how it runs. */
export interface TrafficPathOptions {
    /** Corners joined by straight lines, or a curve for one that bends. */
    along: readonly Vec3[] | SplineCurve;
    /** World units a second. */
    speed: number;
    /** From one item to the next where they stand in a queue, and the nearest two may be put to each other. */
    spacing: number;
    /** How far along the front item goes, and waits: the end where it is not given. */
    stop?: number;
    /** What the items' tops face, world up where it is not given. */
    up?: Vec3;
    /** The path is in this entity's space, and goes where it goes. */
    parent?: Entity;
}

/** What items of one kind are drawn as. */
export interface TrafficKindOptions {
    /** `mesh` is needed; the rest is a MeshRenderer's. */
    look: Partial<MeshRendererData>;
    /** From the mesh to its place on the path, where +Z is the way it moves and +Y is up. */
    position?: Vec3;
    rotation?: Quat;
    scale?: Vec3;
    /** Coarser meshes and how far each is drawn, as on a MeshInstances. Chosen for a region of items as a whole. */
    levels?: Partial<MeshInstancesData>;
}

interface PathRecord {
    region: string;
    parent: Entity | undefined;
    /** By kind: the set its items here are drawn with. */
    sets: Array<SetRecord | undefined>;
}

interface SetRecord { id: number; holder: Entity; }

/** The furthest a sampled path may be from the curve, as a share of the spacing, and the finest it is cut to get there. */
const SAMPLE_ERROR = 0.005;
const FINEST_SAMPLE = 0.05;

const UP: Vec3 = { x: 0, y: 1, z: 0 };

const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const unit = (a: Vec3): Vec3 | null => {
    const l = Math.hypot(a.x, a.y, a.z);
    return l > 1e-6 ? { x: a.x / l, y: a.y / l, z: a.z / l } : null;
};

/**
 * Points evenly spaced along `curve`, seven floats each: position, then the turn that has +Z run along it and +Y as near `up` as it goes.
 * As few as stay within a hair of the curve: a straight path is its two ends.
 */
export function samplePath(curve: SplineCurve, spacing: number, up: Vec3 = UP): Float32Array {
    const at = (s: number): Vec3 => { const [x, y, z] = curve.position(s); return { x, y, z }; };
    const most = Math.max(1, Math.ceil(curve.length / Math.max(spacing * FINEST_SAMPLE, 1e-9)));
    const reach = (spacing * SAMPLE_ERROR) ** 2;
    let pieces = 1;
    const strays = (): boolean => {
        const step = curve.length / pieces;
        for (let i = 0; i < pieces; i++) {
            const a = at(i * step), b = at((i + 1) * step);
            for (let k = 1; k < 8; k++) {
                const t = k / 8, p = at((i + t) * step);
                const dx = a.x + (b.x - a.x) * t - p.x, dy = a.y + (b.y - a.y) * t - p.y, dz = a.z + (b.z - a.z) * t - p.z;
                if (dx * dx + dy * dy + dz * dz > reach) return true;
            }
        }
        return false;
    };
    while (pieces < most && strays()) pieces = Math.min(pieces * 2, most);
    const out = new Float32Array((pieces + 1) * 7);
    const step = curve.length / pieces;
    let side: Vec3 | null = null;
    for (let i = 0; i <= pieces; i++) {
        const s = i * step, p = at(s);
        const before = at(Math.max(s - step / 2, 0)), after = at(Math.min(s + step / 2, curve.length));
        const ahead = unit({ x: after.x - before.x, y: after.y - before.y, z: after.z - before.z }) ?? { x: 0, y: 0, z: 1 };
        // Straight up or down there is no "as near up as it goes": the side it had goes on.
        side = unit(cross(up, ahead)) ?? (side && unit(cross(cross(ahead, side), ahead))) ?? unit(cross({ x: 0, y: 0, z: 1 }, ahead)) ?? { x: 1, y: 0, z: 0 };
        const turn = q.fromAxes(side, cross(ahead, side), ahead);
        out.set([p.x, p.y, p.z, turn.x, turn.y, turn.z, turn.w], i * 7);
    }
    return out;
}

const packed = (c: Partial<Color> | undefined): number => {
    const byte = (v: number | undefined): number => Math.round(Math.min(Math.max(v ?? 1, 0), 1) * 255);
    return c ? byte(c.r) | (byte(c.g) << 8) | (byte(c.b) << 16) : 0xFFFFFF;
};

/**
 * Items on their way along paths, tens of thousands of them for the cost of the few that come and go. Read it as the `PathTraffic`
 * resource. Paths, kinds and items are numbers from 1; 0 is none.
 *
 * It decides nothing: a server that has the last word keeps its own books, and tells this what to show.
 *
 * @experimental
 */
export class PathTrafficAPI {
    /** Move the clock with `Time.elapsed`. A game with a clock of its own (a server's ticks) turns it off and calls {@link setClock}. */
    followsTime = true;
    /** Side of the blocks of the world whose items are drawn, and left out of a view, together; 0 is 64 metres. For paths added from now on. */
    regionSize = 0;

    private readonly paths_ = new Map<number, PathRecord>();
    private readonly kinds_: TrafficKindOptions[] = [];
    private readonly sets_ = new Map<string, SetRecord>();
    private readonly registry_: CppRegistry;

    /** @internal */
    constructor(private readonly world_: World, private readonly engine_: NonNullable<EngineApi>) {
        this.registry_ = world_.getCppRegistry() as CppRegistry;
    }

    /** A path for items to move along, from its first point on. 0 when it has no length or there is no room for it. */
    addPath(options: TrafficPathOptions): number {
        const { along, speed, spacing } = options;
        const curve = along instanceof SplineCurve ? along
            : new SplineCurve(along.map((p) => ({ x: p.x, y: p.y, z: p.z, width: 1, type: 'linear' as const })));
        if (!(curve.length > 0) || !(speed >= 0) || !(spacing > 0)) {
            log.warn('pathTraffic', 'a path needs a length, a spacing above zero and a speed of zero or more', { length: curve.length, speed, spacing });
            return 0;
        }
        const samples = samplePath(curve, spacing, options.up);
        const id = this.withFloats_(samples, (ptr) => this.engine_.pathTraffic_addPath?.(
            this.registry_, ptr, samples.length / 7, curve.length, speed, spacing, options.stop ?? -1) ?? 0);
        if (id === 0) return 0;
        const [x, y, z] = curve.position(curve.length / 2);
        const side = this.regionSize || 6400 * worldUnitScale();
        const cell = (v: number): number => Math.floor(v / side);
        this.paths_.set(id, { region: `${cell(x)},${cell(y)},${cell(z)},${options.parent ?? ''}`, parent: options.parent, sets: [] });
        return id;
    }

    /** Takes a path away, and what is on it. */
    removePath(path: number): void {
        this.engine_.pathTraffic_removePath?.(this.registry_, path);
        this.paths_.delete(path);
    }

    /** Runs a path faster, slower, or not at all (0). Everything on it stays where it is and goes on from there. */
    setSpeed(path: number, speed: number): void {
        this.engine_.pathTraffic_setSpeed?.(this.registry_, path, speed);
    }

    /** A kind of item, for {@link enter}. */
    addKind(options: TrafficKindOptions): number {
        return this.kinds_.push(options);
    }

    /**
     * Puts an item of `kind` on `path`, `distance` along it.
     * @param color  Multiplied into the kind's.
     * @return The item, 0 where another is nearer than the spacing.
     */
    enter(path: number, kind: number, distance = 0, color?: Partial<Color>): number {
        const on = this.paths_.get(path);
        if (!on) return 0;
        let set = on.sets[kind] ?? this.setOf_(on, kind);
        if (!set) return 0;
        const item = this.engine_.pathTraffic_enter?.(this.registry_, path, set.id, distance, packed(color)) ?? 0;
        if (item !== 0 || this.world_.valid(set.holder)) return item;
        // What draws them went with a scene: there is another to be had.
        this.forget_(set);
        set = this.setOf_(on, kind);
        return set ? this.engine_.pathTraffic_enter?.(this.registry_, path, set.id, distance, packed(color)) ?? 0 : 0;
    }

    /** Takes an item off. The ones behind it move up. False for one that is gone already. */
    leave(item: number): boolean {
        return this.engine_.pathTraffic_leave?.(this.registry_, item) ?? false;
    }

    /** The item furthest along, 0 on an empty path. */
    front(path: number): number {
        return this.engine_.pathTraffic_front?.(this.registry_, path) ?? 0;
    }

    /** The item behind `item`, 0 for the last. */
    behind(item: number): number {
        return this.engine_.pathTraffic_behind?.(this.registry_, item) ?? 0;
    }

    /** How far along its path an item is now, below 0 for one that is gone. */
    distance(item: number): number {
        return this.engine_.pathTraffic_distance?.(this.registry_, item) ?? -1;
    }

    /** How many items a path has. */
    count(path: number): number {
        return this.engine_.pathTraffic_count?.(this.registry_, path) ?? 0;
    }

    /**
     * When, on the clock, the front item gets to the stop if nothing changes until then: a time past where it stands there, infinity
     * for none. Look again when it comes round, rather than at every path every frame.
     */
    arrival(path: number): number {
        return this.engine_.pathTraffic_arrival?.(this.registry_, path) ?? Infinity;
    }

    /**
     * The time, in seconds. Call it before the items of a tick come and go.
     * @param now    When what happens from here on happens.
     * @param shown  The time the picture is of: a little before `now` where a game draws between its ticks.
     */
    setClock(now: number, shown = now): void {
        this.engine_.pathTraffic_setClock?.(this.registry_, now, shown);
    }

    /** Takes every path away, and every kind. */
    clear(): void {
        for (const path of [...this.paths_.keys()]) this.removePath(path);
        for (const { holder } of this.sets_.values()) if (this.world_.valid(holder)) this.world_.despawn(holder);
        this.sets_.clear();
        this.kinds_.length = 0;
    }

    /** @internal Whether there is a path at all. */
    get running_(): boolean { return this.paths_.size > 0; }

    private forget_(set: SetRecord): void {
        for (const [key, known] of this.sets_) if (known === set) this.sets_.delete(key);
        for (const path of this.paths_.values()) path.sets = path.sets.map((s) => (s === set ? undefined : s));
    }

    private setOf_(path: PathRecord, kind: number): SetRecord | undefined {
        const options = this.kinds_[kind - 1];
        if (!options) return undefined;
        const key = `${kind}|${path.region}`;
        let set = this.sets_.get(key);
        if (!set) {
            const world = this.world_;
            const holder = world.spawn(`Traffic ${key}`);
            world.insert(holder, RuntimeOnly);
            world.insert(holder, Transform, {});
            world.insert(holder, MeshRenderer, options.look);
            const levels = options.levels && getComponent('MeshInstances');
            if (levels) world.insert(holder, levels, options.levels);
            if (path.parent !== undefined) world.setParent(holder, path.parent);
            const id = this.withFloats_(localOf(options), (ptr) => this.engine_.pathTraffic_addSet?.(this.registry_, holder, ptr) ?? 0);
            if (id === 0) {
                world.despawn(holder);
                return undefined;
            }
            set = { id, holder };
            this.sets_.set(key, set);
        }
        path.sets[kind] = set;
        return set;
    }

    private withFloats_(floats: Float32Array, use: (ptr: number) => number): number {
        const { _malloc, _free } = this.engine_;
        if (!_malloc || !_free || !this.engine_.HEAPU8) return 0;
        return withScratch({ _malloc, _free }, (alloc) => {
            const ptr = alloc(floats.byteLength);
            new Float32Array(this.engine_.HEAPU8!.buffer, ptr, floats.length).set(floats);
            return use(ptr);
        });
    }
}

/** The matrix of a kind's place on the path, by columns. */
function localOf(kind: TrafficKindOptions): Float32Array {
    const turn = kind.rotation ?? q.create(), scale = kind.scale ?? { x: 1, y: 1, z: 1 }, at = kind.position ?? { x: 0, y: 0, z: 0 };
    const x = q.rotate(turn, { x: scale.x, y: 0, z: 0 }), y = q.rotate(turn, { x: 0, y: scale.y, z: 0 }), z = q.rotate(turn, { x: 0, y: 0, z: scale.z });
    return new Float32Array([x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, z.x, z.y, z.z, 0, at.x, at.y, at.z, 1]);
}

/** Things on their way along paths. @experimental */
export const PathTraffic = defineResource<PathTrafficAPI>(null!, 'PathTraffic');
