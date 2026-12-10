// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    wetGround.ts
 * @brief   How wet the ground about the eye is, and how much water stands on it: a map seen from above, stepped each frame.
 *
 * @details The rain effect's Wetness and Puddles say how wet the ground gets and how much of it stands under water. The ground takes
 *          time to get there: a shower wets it in spots that run together, it dries in patches when the rain stops, the puddles fill
 *          only while it rains and last longest in the low places, and the ground a parked car kept dry is still dry when the car
 *          leaves. This map holds that, a texel for each place on the topmost surface about the eye, over the reach of the rain's
 *          shelter map (its cover map, the scene drawn from straight above):
 *            r  how wet the surface is (0 dry to the effect's Wetness)
 *            g  how deep the water stands on it (world units; a centimetre covers the place), which runs downhill to the low places
 *            b  the surface's height over a level near the eye's (half floats hold little far from it), which tells a surface that has
 *               gone (or come) from the one the map has been wetting, and which way the water runs
 *            a  how far the place sits below the ground about it (-1 a crown, 1 a hollow), within a pool's reach: where water gathers.
 *          A place the map has not seen starts where the weather has settled, so a scene opens as wet as its rain says. The rain effect
 *          and the reflections effect read it (WET_MAP_GLSL) and draw the same wet ground and the same pools; past its reach they fall
 *          back to the weather's own values.
 */
import type { App } from '../app/app';
import { defineSystem } from '../ecs/system';
import { Time } from '../ecs/resource';
import { worldUnitsPerMeter } from '../ecs/worldUnits';
import { engineApi } from '../ecs/bridge/engineApi';
import { Material, type MaterialHandle, type ShaderHandle } from '../render/material';
import { Renderer, deviceGeneration } from '../render/renderer';
import { RenderTexture, type RenderTextureHandle } from '../render/renderTexture';
import { periodicRenderPhase } from '../render/renderOrigin';
import { PERIODIC_NOISE2D_CELLS, PERIODIC_NOISE2D_GLSL } from '../render/shaderLib';
import { EditorView } from '../camera/EditorView';
import { PostProcess, type PostProcessAPI } from './PostProcessAPI';
import { SceneManager } from '../scene/sceneManagerResource';
import type { SceneContext } from '../scene/sceneManager';
import { RainCover } from './rainDrops';
import { resolvedRain } from './volumeSystem';
import { runtimeTextureRef } from './runtimeTextures';
import { setWetGround, WET_MAP_TEXTURE } from './wetGroundState';
import { log } from '../util/logger';

/** Texels along the map's side. */
export const WET_MAP_CELLS = 256;
const MIN_PATCH_DRY = 0.4;
const HOLLOW_DRAIN_REDUCTION = 0.7;
// Each render target write rounds the simulation state. A fixed cadence makes that rounding independent of the display's frame rate.
const WET_STEP_SECONDS = 0.05;
/** The most of its water a cell gives each neighbour in one exchange, whatever the step: more and the exchange would overshoot. */
const WET_FLOW_SHARE = 0.2;
/** The most runoff steps a fixed step is cut into: Runoff Speed holds up to this many times a share a cell a fixed step. */
const WET_RUNOFF_STEPS_MOST = 16;
/** Water deeper than this many centimetres runs off for good; a centimetre covers a place. */
const WATER_MOST = 5;
/** How far, in metres, the eye may rise or fall before heights are stored relative to a new level. */
const REF_REACH = 5;
const DRY_PATCH_METRES = 1.5;
/**
 * One step or a copy. u_bakeA = (previous height origin minus the new origin, dt, 1 for no history (2: start dry), 1 to copy).
 * u_bakeB is the previous window (corner x and z relative to this step's corner, cell size, cell count).
 */
const WET_STEP_SHADER = `#pragma shader "Wet Ground"
#pragma version 300 es
#pragma domain PostProcess
#pragma param u_wetState texture default(black) texel(data)
#pragma param u_rainCover texture default(white) texel(data)
#pragma param u_rainCoverOn float default(0)
#pragma param u_rainCover0 vec4 default(1,0,0,0)
#pragma param u_rainCover1 vec4 default(0,1,0,0)
#pragma param u_rainCover2 vec4 default(0,0,1,0)
#pragma param u_rainCover3 vec4 default(0,0,0,1)
#pragma param u_wetCell float default(1)
#pragma param u_wetDryPhase vec4 default(0,0,0,0)
#pragma param u_wetTarget vec4 default(0,0,0,100)
#pragma param u_wetTimes vec4 default(20,90,60,240)
#pragma param u_wetPool float default(350)
#pragma param u_wetRunoff float default(0.5)
#pragma param u_bakeA vec4 default(0,0,1,0)
#pragma param u_bakeB vec4 default(0,0,1,256)
#pragma fragment
precision highp float;
out vec4 fragColor;
const float NONE = -60000.0;
${PERIODIC_NOISE2D_GLSL}
// The topmost surface over (x, z), relative to the current map's height origin.
float wetTop(vec2 xz) {
    if (u_rainCoverOn < 0.5) return NONE;
    mat4 m = mat4(u_rainCover0, u_rainCover1, u_rainCover2, u_rainCover3);
    vec4 c = m * vec4(xz.x, 0.0, xz.y, 1.0);
    vec2 uv = c.xy / c.w * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return NONE;
    float stored = dot(textureLod(u_rainCover, uv, 0.0).rgb, vec3(1.0, 1.0 / 255.0, 1.0 / 65025.0));
    if (stored > 0.9999) return NONE;
    float here = c.z / c.w * 0.5 + 0.5;
    float perUnit = 0.5 * m[1][2];
    return abs(perUnit) > 1e-12 ? (stored - here) / perUnit : NONE;
}
void main() {
    ivec2 texel = ivec2(gl_FragCoord.xy);
    if (u_bakeA.w > 0.5) { fragColor = texelFetch(u_wetState, texel, 0); return; }
    vec2 p = (vec2(texel) + 0.5) * u_wetCell;
    float dt = u_bakeA.y, metre = u_wetTarget.w;
    float h = wetTop(p);
    // How far the place sits below the ground about it, within a pool's reach: three rings of eight, a rise past a rim's height being a
    // wall, not what water gathers against (the screen's basinCoverage, on the map).
    float hollow = 0.0;
    if (h > NONE * 0.5) {
        float reach = u_wetPool * 1.2, rim = reach * 0.12, sum = 0.0;
        for (int k = 1; k <= 3; ++k) {
            for (int i = 0; i < 8; ++i) {
                float a = (float(i) + 0.5 * float(k)) * 0.7853982;
                float hq = wetTop(p + vec2(cos(a), sin(a)) * (reach * float(k) / 3.0));
                if (hq < NONE * 0.5) continue;
                float rise = hq - h;
                sum += clamp(rise, -rim, rim) * step(abs(rise), reach);
            }
        }
        hollow = clamp(sum / (24.0 * rim) * 3.0, -1.0, 1.0);
    }
    // A centimetre of water covers a place; the weather's Puddles is how much of it, on flat ground, the rain keeps covered.
    float covered = 0.01 * metre, target = covered * u_wetTarget.y;
    // A place the map has not seen: as the weather has settled it, more in the hollows.
    float wet = u_wetTarget.x, water = covered * clamp(u_wetTarget.y * (1.0 + 2.2 * hollow), 0.0, 1.0);
    // Unless the ground had dried out before the map was let go: then rain coming back finds it dry.
    if (u_bakeA.z > 1.5) { wet = 0.0; water = 0.0; }
    // The place as the map last held it, in the window it was stepped on; none past it, nor on a first step.
    vec2 f = (p - u_bakeB.xy) / u_bakeB.z;
    bool had = u_bakeA.z < 0.5 && all(greaterThanEqual(f, vec2(0.5))) && all(lessThanEqual(f, vec2(u_bakeB.w - 0.5)));
    if (had) {
        vec4 before = textureLod(u_wetState, f / u_bakeB.w, 0.0);
        bool known = h > NONE * 0.5 && before.b > NONE * 0.5;
        if (known && abs(h - (before.b + u_bakeA.x)) > 0.25 * metre) {
            // Another surface than the one the map wetted (a car drove off the dry ground it kept): it starts dry.
            wet = 0.0;
            water = 0.0;
        } else {
            wet = before.r;
            water = before.g;
            float rain = u_wetTarget.z;
            // Runoff: water goes from a place to each neighbour whose water stands lower, half the difference in level at most and no
            // more than it holds, a share of it a step (as fast as u_wetRunoff, metres a second, crosses a cell). Both of a pair work
            // the same exchange out from the same last step, so water only moves: it runs down a slope and gathers in the low places.
            float share = min(${WET_FLOW_SHARE}, dt * u_wetRunoff * metre / u_wetCell);
            if (share > 0.0 && before.b > NONE * 0.5) {
                float level = before.b + water, moved = 0.0;
                for (int i = 0; i < 4; ++i) {
                    vec2 g = f + (i == 0 ? vec2(1.0, 0.0) : i == 1 ? vec2(-1.0, 0.0) : i == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0));
                    if (any(lessThan(g, vec2(0.5))) || any(greaterThan(g, vec2(u_bakeB.w - 0.5)))) continue;
                    vec4 next = textureLod(u_wetState, g / u_bakeB.w, 0.0);
                    if (next.b < NONE * 0.5) continue;
                    // Both cells are still stored relative to the previous height origin, which cancels from this difference.
                    float other = next.b + next.g;
                    moved += share * (level > other ? min(water, 0.5 * (level - other)) : -min(next.g, 0.5 * (other - level)));
                }
                water = max(water - moved, 0.0);
            }
            // It dries in patches a metre or two across, the low places last.
            float patchy = mix(${MIN_PATCH_DRY}, 1.6, periodicNoise2d(p / (${DRY_PATCH_METRES} * metre) + u_wetDryPhase.xy));
            if (wet < u_wetTarget.x) wet = min(u_wetTarget.x, wet + dt * (0.25 + rain) / u_wetTimes.x);
            else wet = max(u_wetTarget.x, wet - dt * patchy / u_wetTimes.y);
            // Rain fills a place toward the weather's level (a centimetre over Puddle Fill Time), only while it falls; water above it
            // soaks away over Puddle Dry Time, slowest where the ground is lowest. Deeper than WATER_MOST centimetres it runs off for good.
            if (water < target) water = min(target, water + dt * rain * covered / u_wetTimes.z);
            else water = max(target, water - dt * patchy * (1.0 - ${HOLLOW_DRAIN_REDUCTION} * max(hollow, 0.0)) * covered / u_wetTimes.w);
            water = min(water, ${WATER_MOST}.0 * covered);
        }
    }
    fragColor = vec4(wet, water, h, hollow);
}
#pragma end
`;

interface WetPlan { x: number; z: number; cell: number; cells: number }

/**
 * How many steps a fixed step of `dt` seconds is cut into so the water runs at `runoff` metres a second over cells `cell` world units across
 * (`metre` world units a metre): an exchange moves at most WET_FLOW_SHARE of a cell's water, so a faster run, or smaller cells, take more
 * of them, up to WET_RUNOFF_STEPS_MOST.
 */
export function wetRunoffSteps(dt: number, runoff: number, metre: number, cell: number): number {
    const share = (Math.max(dt, 0) * Math.max(runoff, 0) * metre) / Math.max(cell, 1e-6);
    return Math.min(WET_RUNOFF_STEPS_MOST, Math.max(1, Math.ceil(share / WET_FLOW_SHARE - 1e-9)));
}

/** The slowest-drying texels bound how long the effect must keep running after rain. */
export function wetGroundRemaining(previous: number, target: number, dt: number, time: number, puddle = false): number {
    const rate = MIN_PATCH_DRY * (puddle ? 1 - HOLLOW_DRAIN_REDUCTION : 1);
    return Math.max(target, previous - dt * rate / Math.max(time, 0.1));
}

/** The map about the eye: two states stepped between and the texture the effects read. */
export class WetGround {
    private shader: ShaderHandle = 0;
    private materials: MaterialHandle[] = [];
    private states: (RenderTextureHandle | null)[] = [null, null, null];
    private current = 0;
    private before: WetPlan | null = null;
    private pendingSeconds = 0;
    /** The level the last map stored its heights over. */
    private ref = 0;
    private coverRevision = -1;
    private failed = false;

    /** The window the map was last stepped on. */
    get plan(): WetPlan | null {
        return this.before;
    }

    /** The texture the effects read: the last step, copied. */
    get output(): RenderTextureHandle | null {
        return this.states[2] ?? null;
    }

    /**
     * Advances the simulation over `plan` by fixed steps. Returns the time advanced, or null when a bake was refused.
     */
    advance(cover: RainCover, plan: WetPlan, dt: number, target: [number, number, number, number], times: [number, number, number, number], pool: number,
            runoff: number, eyeY: number, startDry = false): number | null {
        if (this.failed) return null;
        if (!this.shader) this.shader = Material.compileShader(WET_STEP_SHADER);
        if (!this.shader) { this.failed = true; return null; }
        if (!this.states[0]) {
            this.states = [0, 1, 2].map(() => RenderTexture.create({ width: WET_MAP_CELLS, height: WET_MAP_CELLS, depth: false, filter: 'linear', floatColor: true }));
            if (this.states.some((s) => !s?.texture)) { this.failed = true; this.releaseTargets(); return null; }
            this.materials = [0, 1].map(i => {
                const material = Material.create({ shader: this.shader });
                Material.setUniform(material, 'u_wetState', Material.tex(this.states[i]!.texture));
                return material;
            });
            this.restart();
        }
        // Once the eye has moved far enough, write heights over the new level and translate the previous heights on the first pass.
        const metre = target[3];
        const previous = this.before;
        const previousRef = this.ref;
        const nextRef = !previous || Math.abs(eyeY - previousRef) > REF_REACH * metre
            ? Math.round(eyeY / metre) * metre : previousRef;
        if (previous) this.pendingSeconds += Math.min(Math.max(dt, 0), 0.25);
        const steps = Math.floor((this.pendingSeconds + 1e-9) / WET_STEP_SECONDS);
        const advanced = steps * WET_STEP_SECONDS;
        this.pendingSeconds = Math.max(0, this.pendingSeconds - advanced);
        if (steps === 0 && previous && previous.x === plan.x && previous.z === plan.z && previousRef === nextRef) return 0;
        this.ref = nextRef;

        // A queued bake reads its material when it draws. Each direction has its own stable source binding.
        const sameOrigin = previous?.x === plan.x && previous.z === plan.z && previousRef === nextRef;
        const coverRevision = sameOrigin ? this.coverRevision : -1;
        const coverInputOrigin = { x: plan.x, y: nextRef, z: plan.z };
        const dryCell = Math.fround(Math.fround(metre) * DRY_PATCH_METRES);
        const dryPhase = {
            x: periodicRenderPhase(plan.x, dryCell, PERIODIC_NOISE2D_CELLS),
            y: periodicRenderPhase(plan.z, dryCell, PERIODIC_NOISE2D_CELLS),
            z: 0, w: 0,
        };
        for (const material of this.materials) {
            this.coverRevision = cover.bind(material, coverRevision, coverInputOrigin);
            Material.setUniform(material, 'u_wetCell', plan.cell);
            Material.setUniform(material, 'u_wetDryPhase', dryPhase);
            Material.setUniform(material, 'u_wetTarget', { x: target[0], y: target[1], z: target[2], w: target[3] });
            Material.setUniform(material, 'u_wetTimes', { x: Math.max(times[0], 0.1), y: Math.max(times[1], 0.1), z: Math.max(times[2], 0.1), w: Math.max(times[3], 0.1) });
            Material.setUniform(material, 'u_wetPool', pool);
            Material.setUniform(material, 'u_wetRunoff', runoff);
        }
        // Each fixed step cut into as many as the water's speed needs, so Runoff Speed is the speed it runs at.
        const parts = steps ? wetRunoffSteps(WET_STEP_SECONDS, runoff, target[3], plan.cell) : 1;
        for (let i = 0; i < Math.max(steps, 1) * parts; i++) {
            const heightOffset = i === 0 && previous ? previousRef - nextRef : 0;
            if (!this.step(plan, steps ? WET_STEP_SECONDS / parts : 0, startDry, heightOffset)) { this.failed = true; return null; }
        }
        return this.copyOut() ? advanced : null;
    }

    private step(plan: WetPlan, dt: number, startDry: boolean, heightOffset: number): boolean {
        const was = this.before;
        const to = 1 - this.current;
        const ticket = Renderer.bakeMaterial(this.materials[this.current]!, this.shader, this.states[to]!.target, 0, 0, plan.cells, plan.cells,
            [heightOffset, dt, was ? 0 : startDry ? 2 : 1, 0], was ? [was.x - plan.x, was.z - plan.z, was.cell, was.cells] : [0, 0, 1, plan.cells]);
        if (!ticket) return false;
        void Renderer.bakeState(ticket);
        this.current = to;
        this.before = plan;
        return true;
    }

    private copyMaterial: MaterialHandle = 0;
    private copyOut(): boolean {
        if (!this.copyMaterial) this.copyMaterial = Material.create({ shader: this.shader });
        const out = this.states[2]!;
        Material.setUniform(this.copyMaterial, 'u_wetState', Material.tex(this.states[this.current]!.texture));
        const ticket = Renderer.bakeMaterial(this.copyMaterial, this.shader, out.target, 0, 0, WET_MAP_CELLS, WET_MAP_CELLS, [0, 0, 0, 1], [0, 0, 1, WET_MAP_CELLS]);
        if (!ticket) return false;
        void Renderer.bakeState(ticket);
        return true;
    }

    /** Forgets the history: the next step starts where the weather has settled. */
    restart(): void {
        this.before = null;
        this.pendingSeconds = 0;
    }

    private releaseTargets(): void {
        for (const s of this.states) if (s) RenderTexture.release(s);
        this.states = [null, null, null];
    }

    release(): void {
        this.releaseTargets();
        for (const material of this.materials) if (material) Material.release(material);
        this.materials = [];
        if (this.copyMaterial) Material.release(this.copyMaterial);
        this.copyMaterial = 0;
        if (this.shader) Material.releaseShader(this.shader);
        this.shader = 0;
        this.restart();
        this.coverRevision = -1;
        this.failed = false;
    }
}

/** Steps the wet ground about the view being drawn each frame the rain effect is on, and lets it go when it is not. */
export function wetGroundSystem(app: App) {
    const map = new WetGround();
    const cover = new RainCover();
    let api: PostProcessAPI | null = null;
    let scene: SceneContext | null = null;
    let world: symbol | undefined;
    let generation = -1, warned = false;
    let wetLeft = 0, waterLeft = 0;
    // The map was let go because the ground had dried out: when rain comes back it starts from dry ground, not from settled weather.
    let driedOut = false;
    const stop = (): void => {
        if (map.output) map.release();
        wetLeft = waterLeft = 0;
        if (api) setWetGround(api, null);
    };
    const begin = defineSystem([], () => {
        const next = app.hasResource(PostProcess) ? app.getResource(PostProcess) : null;
        const scenes = app.hasResource(SceneManager) ? app.getResource(SceneManager) : null;
        const name = scenes?.getActive();
        const nextScene = name ? scenes?.getScene(name) ?? null : null;
        const nextWorld = app.world.entityLifetime;
        const nextGeneration = deviceGeneration();
        if (nextGeneration !== generation) {
            generation = nextGeneration;
            map.release();
            cover.resetDevice();
            if (api) setWetGround(api, null);
        }
        if (api !== next || scene !== nextScene || world !== nextWorld) {
            if (api) setWetGround(api, null);
            map.restart();
            driedOut = false;
            api = next;
            scene = nextScene;
            world = nextWorld;
        }
    }, { name: 'WetGroundBeginFrame', runWhenPaused: true });
    const system = defineSystem([], () => {
        if (!api) { stop(); return; }
        const view = app.hasResource(EditorView) ? app.getResource(EditorView) : null;
        const rain = resolvedRain(api, !!view?.active);
        const get = (name: string, fallback: number): number => rain?.effect.uniforms.get(name) ?? fallback;
        const wetness = get('u_wetness', 1), puddles = get('u_puddles', 0.3);
        if (!rain || (wetness <= 0 && puddles <= 0 && !map.plan)) { stop(); return; }
        cover.update(engineApi(app));
        const unit = worldUnitsPerMeter();
        const reach = get('u_shelterRange', 3000);
        const cell = (2 * reach) / WET_MAP_CELLS;
        const plan: WetPlan = {
            x: Math.round(rain.eye.x / cell - WET_MAP_CELLS / 2) * cell, z: Math.round(rain.eye.z / cell - WET_MAP_CELLS / 2) * cell, cell, cells: WET_MAP_CELLS,
        };
        if (map.plan && Math.abs(map.plan.cell - cell) > 1e-6 * cell) map.restart();
        const falling = Math.min(Math.max(get('u_intensity', 1), 0), 2);
        const dryTime = get('u_dryTime', 90), drainTime = get('u_drainTime', 240);
        const hadHistory = !!map.plan;
        const runoff = get('u_runoff', 0.5);
        const advanced = map.advance(cover, plan, app.getResource(Time).delta, [wetness, puddles, falling, unit],
            [get('u_soakTime', 20), dryTime, get('u_fillTime', 60), drainTime], get('u_puddleScale', 350), runoff, rain.eye.y, driedOut);
        if (advanced !== null) driedOut = false;
        if (advanced !== null) {
            wetLeft = wetGroundRemaining(hadHistory ? wetLeft : 0, wetness, advanced, dryTime);
            // Water that runs gathers in the low places as deep as WATER_MOST centimetres, which then take longest to dry.
            const deepest = runoff > 0 && puddles > 0 && falling > 0 ? WATER_MOST : puddles;
            waterLeft = wetGroundRemaining(hadHistory ? waterLeft : 0, Math.max(deepest, 0), advanced, drainTime, true);
            if (wetLeft <= 0 && waterLeft <= 0) { stop(); driedOut = true; return; }
        }
        const out = map.output;
        setWetGround(api, advanced !== null && out?.texture ? { ref: runtimeTextureRef(WET_MAP_TEXTURE, out.texture), x: plan.x, z: plan.z, size: 2 * reach, metre: unit } : null);
        if (advanced === null && !warned) { warned = true; log.warn('weather', 'the wet ground map could not be stepped: the rain wets the ground at once'); }
    }, { name: 'WetGroundSystem', runWhenPaused: true });
    return {
        begin,
        system,
        dispose: () => {
            try { map.release(); }
            finally {
                cover.dispose();
                if (api) setWetGround(api, null);
            }
        },
    };
}
