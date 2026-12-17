// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    NavPlugin.ts
 * @brief   Bakes NavVolumes and drives NavAgents: plan-on-demand + path following.
 *
 * Per-entity runtime paths live in a closure Map so NavAgent stays serializable. An agent with a
 * CharacterController3D is steered through its solver; any other agent's Transform is moved directly.
 */

import type { App, Plugin } from '../../app/app';
import type { Entity, Vec3 } from '../../types';
import { defineSystem, Schedule, GetWorld } from '../../ecs/system';
import { Res, Time, type TimeData } from '../../ecs/resource';
import {
    Transform,
    type AnyComponentDef,
    type ComponentData,
} from '../../ecs/component';
import { playModeOnly } from '../../ecs/env';
import { CharacterController3D } from '../../physics3d/Physics3DComponents';
import { log } from '../../util/logger';
import { Navigation, Nav } from './Navigation';
import { NavAgent } from './NavAgent';
import { NavVolume } from './NavVolume';
import { NavObstacle } from './NavObstacle';
import { buildNavMesh } from './navmesh/build';
import { collectNavGeometry, navGeometryReady, type NavGeometry } from './navGeometry';
import { StreamedNavigation } from './navStreaming';
import { worldResidencyView } from '../../residency/WorldStreamer';
import { manifestPlane } from '../../residency/cells';
import {
    applyObstaclesToGrid, collectNavObstacles, navObstacleDigest,
    collectNavLinks, navLinkDigest, collectNavAreas, navAreaDigest, applyAreasToGrid, FIRST_AREA,
    type NavObstacleBox, type NavAreaBox,
} from './navObstacles';
import { NavGrid, gridStandingQuery } from './NavGrid';
import { NavMesh, meshStandingQuery, type NavLinkSegment } from './NavMesh';
import { NavLink } from './NavLink';
import { NavArea } from './NavArea';
import { setupNavDebugDraw } from './NavDebugDraw';
import { PluginInstallations } from '../../app/pluginInstallations';
import { advanceAlongPath } from './follow';
import { avoidVelocity, type AvoidanceNeighbour } from './avoidance';
import { NavCrowd, type CrowdBody } from './navCrowd';
import { planNavigation } from './navPlanning';

export interface AgentRuntime {
    waypoints: Vec3[];
    index: number;
    plannedX: number;
    plannedY: number;
    plannedZ: number;
    plannedRadius?: number;
    partial?: boolean;
    needsReplan?: boolean;
    recoveringStart?: boolean;
    stallTime?: number;
    repathTimer: number;
    reachable: boolean;
    /** Last frame's velocity on the two steering axes, which reciprocal avoidance reads. */
    velocityA: number;
    velocityB: number;
}

/** Callers pass null instead until mesh collider assets have loaded, since a volume is baked once. */
export type NavGeometryProvider = (min: Vec3, max: Vec3, layers: number) => NavGeometry;

/** A scene has one navigable world: only the first volume is baked and the rest are reported. */
export function bakeVolumes(
    world: NavWorldView,
    nav: Navigation,
    geometry: NavGeometryProvider | null,
    baked: Set<Entity>,
    obstacles: readonly NavObstacleBox[] = [],
    links: readonly NavLinkSegment[] = [],
    areas: readonly NavAreaBox[] = [],
): void {
    if (!geometry) return;
    const volumes = world.getEntitiesWithComponents([NavVolume, Transform]);
    for (const entity of volumes) {
        if (baked.has(entity)) continue;
        const volume = world.get(entity, NavVolume);
        const at = world.get(entity, Transform).position;
        const h = volume.halfExtents;
        const min = { x: at.x - h.x, y: at.y - h.y, z: at.z - h.z };
        const max = { x: at.x + h.x, y: at.y + h.y, z: at.z + h.z };

        const geo = geometry(min, max, volume.layers);
        baked.add(entity);

        const mesh = buildNavMesh(geo.verts, geo.indices, {
            min, max,
            cellSize: volume.cellSize,
            cellHeight: volume.cellHeight,
            maxSlopeDegrees: volume.maxSlopeDegrees,
            agentHeight: volume.agentHeight,
            agentRadius: volume.agentRadius,
            stepHeight: volume.stepHeight,
            obstacles,
            links,
            areas,
        });
        nav.setSurface(mesh);

        // Baked once, so an empty result stays empty: say why agents will not move.
        if (mesh.polyCount === 0) {
            log.warn('nav', `NavVolume on entity ${entity} baked no walkable ground from `
                + `${geo.bodyCount} static bodies — check that it covers the floor, that the`
                + ' floor is a STATIC RigidBody3D, and that `layers` includes it');
        }
        if (volumes.length > 1) {
            for (const other of volumes) baked.add(other);
            log.warn('nav', `${volumes.length} NavVolumes in this scene — only the first is`
                + ' baked, since a scene has one navigable world; make one box big enough'
                + ' to hold the level instead');
        }
        return;
    }
}

/**
 * Returns whether a mesh must be rebaked; a door opening is a bake, throttled to one per NAV_REBAKE_MS. Grids are
 * re-marked in place immediately.
 */
export function updateObstacles(
    nav: Navigation, obstacles: readonly NavObstacleBox[], state: ObstacleState, now: number,
): boolean {
    const digest = navObstacleDigest(obstacles);
    const grid = nav.surface instanceof NavGrid ? nav.surface : null;
    const changed = digest !== state.digest;
    // A newly installed grid has never had the obstacles put on it, however long they have stood still.
    const unmarked = grid !== null && grid !== state.grid;
    if (!changed && !unmarked) return false;
    if (changed && !grid && now - state.at < NAV_REBAKE_MS) {
        // Warn once: an obstacle that never settles rebuilds the world several times a second.
        if (++state.deferred === REBAKE_COMPLAINT) {
            log.warn('nav', 'a NavObstacle keeps moving, so the navigable world keeps being'
                + ' rebuilt — an obstacle is for something that blocks and then stops,'
                + ' not for something that travels');
        }
        return false;
    }
    state.digest = digest;
    state.at = now;
    state.deferred = 0;
    if (grid) {
        applyObstaclesToGrid(grid, obstacles);
        state.grid = grid;
    }
    return changed;
}

/** Separate from obstacles: a link joins polygons that already exist, so moving one costs a lookup, not a bake. */
export function updateLinks(
    nav: Navigation, links: readonly NavLinkSegment[], state: LinkState,
): void {
    const digest = navLinkDigest(links);
    const mesh = nav.surface instanceof NavMesh ? nav.surface : null;
    if (digest === state.digest && mesh === state.mesh) return;
    state.digest = digest;
    state.mesh = mesh;
    if (mesh) { mesh.connect(links); nav.invalidatePaths(); }
}

export interface ObstacleState {
    digest: number;
    at: number;
    deferred: number;
    grid: NavGrid | null;
}

export interface LinkState {
    digest: number;
    mesh: NavMesh | null;
}

/** Applies the prices and returns whether a patch moved: a price is a lookup, a place is a bake. */
export function updateAreas(
    nav: Navigation, areas: ReadonlyArray<NavAreaBox & { cost: number }>, state: AreaState,
): boolean {
    const surface = nav.surface;
    if (surface instanceof NavMesh) {
        for (let id = FIRST_AREA; id < 256; id++) surface.setAreaCost(id, 1);
        for (const area of areas) surface.setAreaCost(area.area, area.cost);
    } else if (surface instanceof NavGrid) {
        applyAreasToGrid(surface, areas);
    }
    const digest = navAreaDigest(areas);
    if (digest === state.digest) return false;
    state.digest = digest;
    return true;
}

export interface AreaState {
    digest: number;
}

/** Shortest gap between rebuilds, so something that keeps moving does not take the frame rate with it. */
const NAV_REBAKE_MS = 200;
/** Deferred rebuilds in a row before the warning. */
const REBAKE_COMPLAINT = 8;

/** The slice of `World` the nav step needs, so tests can inject a fake. */
export interface NavWorldView {
    getEntitiesWithComponents(components: readonly AnyComponentDef[]): readonly Entity[];
    has<C extends AnyComponentDef>(entity: Entity, component: C): boolean;
    get<C extends AnyComponentDef>(entity: Entity, component: C): ComponentData<C>;
    set<C extends AnyComponentDef>(entity: Entity, component: C, data: ComponentData<C>): void;
}

export function stepNavigation(
    world: NavWorldView,
    nav: Navigation,
    dt: number,
    runtimes: Map<Entity, AgentRuntime>,
): void {
    if (dt <= 0) return;

    // Agents steer on the two axes the surface's up leaves out: x/y on a flat scene, x/z otherwise.
    const flat = Math.abs(nav.surface?.up.z ?? 0) > Math.abs(nav.surface?.up.y ?? 1);
    const entities = world.getEntitiesWithComponents([NavAgent, Transform]);
    if (nav.surfaceUpdatePending) {
        nav.planningStats.completed = 0; nav.planningStats.elapsedMs = 0; nav.planningStats.pending = 0;
        for (const entity of entities) {
            if (!world.get(entity, NavAgent).hasTarget) continue;
            nav.planningStats.pending++;
            clearNavigationVelocity(world, entity, runtimes);
        }
        return;
    }
    const blocked = planNavigation(world, nav, dt, runtimes, entities);
    // Agents awaiting a valid route must not retain old steering velocity. Keep
    // vertical velocity: gravity and the character solver still own that axis.
    for (const entity of entities) {
        if (blocked.has(entity) || (!runtimes.get(entity)?.reachable && world.get(entity, NavAgent).hasTarget)) {
            clearNavigationVelocity(world, entity, runtimes);
        }
    }
    const crowd = gatherCrowd(world, entities, runtimes, flat);

    for (const entity of entities) {
        const agent = world.get(entity, NavAgent);
        if (!agent.hasTarget || blocked.has(entity)) continue;

        const rt = runtimes.get(entity);

        // An unreachable agent keeps its runtime for throttled retry rather than replanning every frame.
        if (!rt?.reachable) continue;
        if (rt.partial && rt.index >= rt.waypoints.length) continue;

        const tf = world.get(entity, Transform);
        // A character's solver collides, steps up and falls; writing its Transform would fight all three.
        const character = world.has(entity, CharacterController3D)
            ? world.get(entity, CharacterController3D) : null;
        const steering = agent.radius > 0
            ? crowd.neighbours(entity, tf.position.x, flat ? tf.position.y : tf.position.z, agent.radius)
            : null;
        const done = character && character.enabled !== false
            ? steerCharacter(world, entity, agent, rt, character, dt, flat, steering, nav)
            : walkTransform(world, entity, agent, rt, tf, dt, flat, steering, nav);

        if (done) {
            if (rt.partial) {
                rt.index = rt.waypoints.length;
                if (agent.arrived) { agent.arrived = false; world.set(entity, NavAgent, agent); }
                continue;
            }
            agent.arrived = true;
            agent.hasTarget = false;
            world.set(entity, NavAgent, agent);
            runtimes.delete(entity);
        }
    }
}

/** Stop only navigation's steering axes; gravity and inactive bodies keep theirs. */
function clearNavigationVelocity(world: NavWorldView, entity: Entity, runtimes: Map<Entity, AgentRuntime>): void {
    const rt = runtimes.get(entity);
    if (rt) { rt.velocityA = 0; rt.velocityB = 0; }
    if (!world.has(entity, CharacterController3D)) return;
    const character = world.get(entity, CharacterController3D);
    if (character.enabled === false) return;
    character.velocity.x = 0; character.velocity.z = 0;
    world.set(entity, CharacterController3D, character);
}

/** An agent routed as a point (radius 0) neither gives way nor is given way to. */
function gatherCrowd(
    world: NavWorldView, entities: readonly Entity[],
    runtimes: Map<Entity, AgentRuntime>, flat: boolean,
): NavCrowd {
    const out: CrowdBody[] = [];
    for (const entity of entities) {
        const agent = world.get(entity, NavAgent);
        if (agent.radius <= 0) continue;
        const at = world.get(entity, Transform).position;
        const rt = runtimes.get(entity);
        out.push({
            entity,
            order: out.length,
            x: at.x,
            z: flat ? at.y : at.z,
            vx: rt?.velocityA ?? 0,
            vz: rt?.velocityB ?? 0,
            radius: agent.radius,
        });
    }
    return new NavCrowd(out);
}

/** Straight at the next waypoint, bent round `neighbours` when there are any. */
function steerTo(
    target: Vec3, at: Vec3, agent: ComponentData<typeof NavAgent>, rt: AgentRuntime,
    flat: boolean, neighbours: AvoidanceNeighbour[] | null, nav: Navigation, dt: number,
): { a: number; b: number } {
    const a = at.x;
    const b = flat ? at.y : at.z;
    const da = target.x - a;
    const db = (flat ? target.y : target.z) - b;
    const length = Math.hypot(da, db);
    const speed = Math.min(agent.speed, length / Math.max(dt, 1e-6));
    const want = {
        x: length > 0 ? (da / length) * speed : 0,
        z: length > 0 ? (db / length) * speed : 0,
    };
    if (!neighbours) return { a: want.x, b: want.z };

    const surface = nav.surface;
    const height = flat ? at.z : at.y;
    const v = avoidVelocity(
        { x: a, z: b, vx: rt.velocityA, vz: rt.velocityB, radius: agent.radius },
        want, neighbours,
        {
            horizon: AVOID_HORIZON,
            maxSpeed: speed,
            // Overridden and custom surface queries keep their original visit order.
            deferSurfaceCheck: (surface instanceof NavGrid && surface.isNavigable === gridStandingQuery)
                || (surface instanceof NavMesh && surface.isNavigable === meshStandingQuery),
            canStand: surface
                ? (px, pz) => surface.isNavigable(
                    flat ? { x: px, y: pz, z: height } : { x: px, y: height, z: pz }, { radius: agent.radius })
                : undefined,
        },
    );
    return { a: v.x, b: v.z };
}

function gridMoveFits(nav: Navigation, from: Vec3, to: Vec3, radius: number): boolean {
    if (radius <= 0 || !(nav.surface instanceof NavGrid) || (from.x === to.x && from.y === to.y && from.z === to.z)) return true;
    const count = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / (nav.surface.cellSize / 4)));
    if (count > 512) return false;
    for (let i = 1; i <= count; i++) if (!nav.surface.isNavigable({ x: from.x + (to.x - from.x) * i / count, y: from.y + (to.y - from.y) * i / count, z: from.z + (to.z - from.z) * i / count }, { radius })) return false;
    return true;
}

/** Seconds ahead a collision with another body is worth steering round. */
const AVOID_HORIZON = 1.6;

/** Returns whether the goal is reached. */
function walkTransform(
    world: NavWorldView, entity: Entity, agent: ComponentData<typeof NavAgent>,
    rt: AgentRuntime, tf: ComponentData<typeof Transform>, dt: number,
    flat: boolean, neighbours: AvoidanceNeighbour[] | null, nav: Navigation,
): boolean {
    if (neighbours) return walkAmongBodies(world, entity, agent, rt, tf, dt, flat, neighbours, nav);
    const pos = { x: tf.position.x, y: tf.position.y, z: tf.position.z };
    const index = advanceAlongPath(pos, rt.waypoints, rt.index, agent.speed * dt);
    if (!gridMoveFits(nav, tf.position, pos, agent.radius)) { rt.needsReplan = true; rt.velocityA = 0; rt.velocityB = 0; return false; }
    rt.index = index;
    rt.velocityA = 0;
    rt.velocityB = 0;
    tf.position.x = pos.x;
    tf.position.y = pos.y;
    tf.position.z = pos.z;
    world.set(entity, Transform, tf);

    // Arrival is a distance, not the end of the list: an agent chasing a target must stop short of it.
    const goal = rt.waypoints[rt.waypoints.length - 1];
    const withinGoal = goal !== undefined && agent.arriveRadius > 0
        && Math.hypot(goal.x - pos.x, goal.y - pos.y, goal.z - pos.z) <= agent.arriveRadius;
    return rt.index >= rt.waypoints.length || withinGoal;
}

/** Steered rather than marched, since a route walked exactly goes through whoever stands on it. */
function walkAmongBodies(
    world: NavWorldView, entity: Entity, agent: ComponentData<typeof NavAgent>,
    rt: AgentRuntime, tf: ComponentData<typeof Transform>, dt: number,
    flat: boolean, neighbours: AvoidanceNeighbour[], nav: Navigation,
): boolean {
    const pos = tf.position;
    // Intermediate cell centres may be occupied by a parked body. Join the
    // following segment only if the whole body fits; never skip the final goal.
    const waypoint = rt.waypoints[rt.index];
    if (waypoint && rt.index + 1 < rt.waypoints.length
        && neighbours.some(n => Math.hypot(n.x - waypoint.x, n.z - (flat ? waypoint.y : waypoint.z)) < agent.radius + n.radius)
        && nav.surface instanceof NavGrid && nav.surface.isNavigable(pos, { radius: agent.radius })
        && gridMoveFits(nav, pos, rt.waypoints[rt.index + 1]!, agent.radius)) {
        rt.index++; rt.recoveringStart = false;
    }
    while (rt.index < rt.waypoints.length) {
        const wp = rt.waypoints[rt.index]!;
        const final = rt.index === rt.waypoints.length - 1;
        const reach = final
            ? Math.max(0, agent.arriveRadius)
            : rt.recoveringStart && rt.index === 0 ? 0.1 : Math.max(agent.speed * dt * 1.5, WAYPOINT_REACH);
        if (planeDistance(wp, pos, flat) > reach
            && !(final && agent.arriveRadius <= 0 && sameGroundPoint(wp, pos, flat))) break;
        rt.index++;
        rt.recoveringStart = false;
    }

    const goal = rt.waypoints[rt.waypoints.length - 1];
    const withinGoal = goal !== undefined && agent.arriveRadius > 0
        && planeDistance(goal, pos, flat) <= agent.arriveRadius;
    const target = rt.waypoints[rt.index];
    if (rt.index >= rt.waypoints.length || withinGoal || target === undefined) {
        rt.velocityA = 0;
        rt.velocityB = 0;
        return true;
    }

    const v = steerTo(target, pos, agent, rt, flat, neighbours, nav, dt);
    const next = { x: pos.x + v.a * dt, y: flat ? pos.y + v.b * dt : pos.y, z: flat ? pos.z : pos.z + v.b * dt };
    if (!gridMoveFits(nav, pos, next, agent.radius)) { rt.needsReplan = true; rt.velocityA = 0; rt.velocityB = 0; return false; }
    rt.stallTime = Math.hypot(v.a, v.b) < 0.01 && agent.speed > 0 ? (rt.stallTime ?? 0) + dt : 0;
    if (rt.stallTime > 0.25 && nav.surface instanceof NavGrid) rt.needsReplan = true;
    rt.velocityA = v.a;
    rt.velocityB = v.b;
    pos.x += v.a * dt;
    if (flat) pos.y += v.b * dt;
    else pos.z += v.b * dt;
    // The axis the route carries is the ground's, followed rather than steered on.
    const height = flat ? target.z : target.y;
    const own = flat ? pos.z : pos.y;
    const lifted = own + (height - own) * Math.min(1, dt * HEIGHT_FOLLOW);
    if (flat) pos.z = lifted; else pos.y = lifted;
    world.set(entity, Transform, tf);
    return false;
}

const HEIGHT_FOLLOW = 8;

function planeDistance(a: Vec3, b: Vec3, flat: boolean): number {
    return Math.hypot(a.x - b.x, (flat ? a.y : a.z) - (flat ? b.y : b.z));
}

/** A native Transform stores Float32 coordinates, including at a zero-radius goal. */
function sameGroundPoint(a: Vec3, b: Vec3, flat: boolean): boolean {
    return Math.fround(a.x) === Math.fround(b.x)
        && Math.fround(flat ? a.y : a.z) === Math.fround(flat ? b.y : b.z);
}

/**
 * Writes only the horizontal velocity; the vertical axis is the solver's, so a step down is a fall. Distances are
 * in the ground plane because a capsule's centre stands above the floor.
 */
function steerCharacter(
    world: NavWorldView, entity: Entity, agent: ComponentData<typeof NavAgent>,
    rt: AgentRuntime, character: ComponentData<typeof CharacterController3D>, dt: number,
    flat: boolean, neighbours: AvoidanceNeighbour[] | null, nav: Navigation,
): boolean {
    const tf = world.get(entity, Transform);
    const pos = tf.position;
    // A body cannot land exactly on a waypoint, so within one frame's step counts as reached; else it orbits.
    const reach = Math.max(agent.speed * dt * 1.5, WAYPOINT_REACH);
    while (rt.index < rt.waypoints.length) {
        const wp = rt.waypoints[rt.index]!;
        const tolerance = rt.index === rt.waypoints.length - 1 ? Math.max(0, agent.arriveRadius) : reach;
        if (Math.hypot(wp.x - pos.x, wp.z - pos.z) > tolerance
            && !(rt.index === rt.waypoints.length - 1 && agent.arriveRadius <= 0 && sameGroundPoint(wp, pos, false))) break;
        rt.index++;
    }

    const goal = rt.waypoints[rt.waypoints.length - 1];
    const withinGoal = goal !== undefined && agent.arriveRadius > 0
        && Math.hypot(goal.x - pos.x, goal.z - pos.z) <= agent.arriveRadius;
    const target = rt.waypoints[rt.index];
    const done = rt.index >= rt.waypoints.length || withinGoal || target === undefined;

    if (done) {
        character.velocity.x = 0;
        character.velocity.z = 0;
        rt.velocityA = 0;
        rt.velocityB = 0;
    } else {
        const v = steerTo(target, pos, agent, rt, flat, neighbours, nav, dt);
        character.velocity.x = v.a;
        character.velocity.z = v.b;
        rt.velocityA = v.a;
        rt.velocityB = v.b;
    }
    world.set(entity, CharacterController3D, character);
    return done;
}

/** Waypoint reach for an agent too slow for its own step to be the answer. */
const WAYPOINT_REACH = 8;

export class NavPlugin implements Plugin {
    name = 'nav';
    private readonly overlays_ = new PluginInstallations<() => void>();
    /** The frame after the last one goes still runs, so the mesh is let go. */
    readonly activeWhen = [NavVolume, NavAgent];

    build(app: App): void {
        app.insertResource(Nav, new Navigation());
        this.overlays_.set(app, setupNavDebugDraw(app));

        const runtimes = new Map<Entity, AgentRuntime>();
        const baked = new Set<Entity>();
        const streamed = new StreamedNavigation();
        const obstacleState: ObstacleState = { digest: 0, at: 0, deferred: 0, grid: null };
        const linkState: LinkState = { digest: 0, mesh: null };
        const areaState: AreaState = { digest: 0 };
        app.world.onDespawn((entity: Entity) => {
            runtimes.delete(entity);
            baked.delete(entity);
        });

        app.addSystemToSchedule(
            Schedule.Update,
            defineSystem(
                [Res(Nav), Res(Time), GetWorld()],
                (nav: Navigation, time: TimeData, world) => {
                    // No solver to wait for, only the mesh assets some colliders read.
                    const provider = navGeometryReady(app.world)
                        ? (min: Vec3, max: Vec3, layers: number) =>
                            collectNavGeometry(app.world, { min, max, layers })
                        : null;
                    const obstacles = collectNavObstacles(app.world);
                    const links = collectNavLinks(app.world);
                    const areas = collectNavAreas(app.world);
                    if (updateObstacles(nav, obstacles, obstacleState, Date.now())) { baked.clear(); streamed.dirtyAll(); }
                    if (updateAreas(nav, areas, areaState)) { baked.clear(); streamed.dirtyAll(); }
                    const streamer = worldResidencyView(app);
                    if (streamer?.manifest && manifestPlane(streamer.manifest) === 'xz') {
                        streamed.update(app.world, nav, streamer, provider, obstacles, areas);
                    } else {
                        bakeVolumes(world as NavWorldView, nav, provider, baked, obstacles, links, areas);
                    }
                    updateLinks(nav, links, linkState);
                    // The mesh a bake just installed has never been told the prices.
                    updateAreas(nav, areas, areaState);
                    stepNavigation(world as NavWorldView, nav, time.delta, runtimes);
                },
                {
                    name: 'NavAgentSystem',
                    touches: {
                        reads: [NavVolume._name, NavObstacle._name, NavLink._name, NavArea._name],
                        writes: [NavAgent._name, Transform._name, CharacterController3D._name],
                    },
                    // For an entity carrying both, the path is the intent, so the follow lands last.
                    runAfter: ['VelocitySystem'],
                },
            ),
            { runIf: playModeOnly },
        );
    }

    cleanup(app?: App): void {
        this.overlays_.take(app)?.();
    }
}

export const navPlugin = new NavPlugin();
