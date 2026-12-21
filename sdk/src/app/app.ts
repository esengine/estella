// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    app.ts
 * @brief   Application builder and web platform integration
 */

import { World } from '../ecs/world';

import { applyAppOptions, applyColorSpace, applyFrameOptions, type SkinCacheConfig } from './renderOptions';
import type { QualityConfig } from '../render/quality';
import { Schedule, type SystemDef, SystemRunner, type SystemSet, mergeOrderingEdges, rescopeSystem, type RunCondition } from '../ecs/system';
import { builtinResource, declaredResource, ResourceStorage, Time, type ResourceDef } from '../ecs/resource';
import { Speculation, SpeculationInstance } from '../ecs/speculation';
import { prepareAot, type AotHost } from '../ecs/aot/installAot';
import type { EventBusAccess } from '../ecs/aot/AotEvents';
import { installNativeAot, nativeAotBindings } from '../ecs/aot/installNativeAot';
import { createNativeHeap } from '../ecs/bridge/nativeHeap';
import type { AotManifest } from '../ecs/aot/AotSystems';
import type { AotRuntime } from '../ecs/aot/AotRuntime';
import { EventRegistry, eventNamed, type EventDef } from '../ecs/event';
import type { ESEngineModule, CppRegistry } from '../wasm';
import type { OutputTransform } from '../postprocess';
import type { BridgeConnectOptions } from '../ecs/bridge/BuiltinBridge';
import { UICameraInfo } from '../ui/core/ui-camera-info';
import { ScreenLayout } from '../ui/core/screen-layout';
import { ScreenOverlay, defaultScreenOverlay } from '../ui/core/screen-overlay';
import { inputPlugin, Input, setInputExecutionHeld } from '../input/input';
import { assetPlugin, releaseRuntimeAssets } from '../asset/AssetPlugin';
import { prefabsPlugin } from '../prefab/prefabServer';
import { breakablePlugin } from '../breakable/breakable';
import { setWasmErrorHandler } from '../wasm/wasmError';
import { corePlugin, DEFAULT_UI_CAMERA_INFO } from './corePlugin';
import {
    ancestors,
    dependencyEdges,
    detectAmbiguities,
    parallelBatches,
    type Ambiguity,
    type ResolveTargets,
} from './ambiguity';
import { accessOf, conflicts, type SystemAccess } from './access';
import { platformNow } from '../platform';
import { bindRenderSurface } from './surface';
import { RenderPipeline } from '../render/renderPipeline';
import { clearWorldDrawCallbacks } from '../render/customDraw';
import type { SceneConfig } from '../scene/sceneManager';
import { SceneManager } from '../scene/sceneManager';
import { sceneManagerPlugin } from '../scene/scenePlugin';
import { getDefaultContext } from '../ecs/context';
import { seedEngineComponents, type AnyComponentDef } from '../ecs/component';
import { cameraPlugin } from '../camera/CameraPlugin';
import type { ScreenScalingData } from '../camera/ScreenScaling';
import { Physics2DRuntime } from '../physics/Physics2DRuntime';
import { SubsystemRegistry } from './subsystems';
import { DOMAIN_SCRIPTS, DOMAIN_UNATTRIBUTED, type ScopeCost, type ScopeRemainder, type SystemCost } from './frameProfile';
import type { SideModuleHost } from '../sideModules/host';
import { watchWebGPUDeviceLoss, Renderer } from '../render/renderer';
import { noteDrawFrame } from '../render/draw';
import { log } from '../util/logger';
import { createAbort, type AbortHandle } from '../util/abort';
import { isAppHostPaused } from './hostPause';
import { CommandsInstance } from '../ecs/commands';

// =============================================================================
// Plugin Interface
// =============================================================================

export type PluginDependency = string | ResourceDef<any>;

export interface Plugin {
    name?: string;
    dependencies?: PluginDependency[];
    before?: string[];
    after?: string[];
    /** Profiler cost domain for this plugin's systems; defaults to `name` (`camera` declares `render`). */
    profileDomain?: string;
    /**
     * While no entity has any of these components, the plugin's systems are skipped. They run one frame past the
     * last one going, so the plugin can release what it held. Absent: always run.
     */
    activeWhen?: readonly AnyComponentDef[];
    build(app: App): void;
    finish?(app: App): void;
    /** Releases acquired resources on quit or a failed build; must tolerate a partial build. */
    cleanup?(app?: App): void;
}

// =============================================================================
// System Entry
// =============================================================================

export type { RunCondition };

/**
 * A frame source other than the page's animation frames: an immersive XR session's, the only frames a headset
 * shows. `request` returns a handle `cancel` takes back. @experimental
 */
export interface FrameSource {
    request(step: (time: number) => void): number;
    cancel(handle: number): void;
}

/** One frame's costs, attributed. The input `buildFrameProfile` folds. */
export interface FrameCosts {
    systems: SystemCost[];
    scopes: ScopeCost[];
}

/**
 * @experimental The loop's clock readings for one completed frame: the one place frame time is measured, for
 * the profiler, the debug channel and the quality controller alike.
 */
export interface FrameTiming {
    /** Counts completed frames, so a reader can tell a new one from the last. */
    seq: number;
    /** Interval since the previous frame, before simulation speed or delta clamping. */
    frameMs: number;
    /** First system to last; -1 without a clock. The rest of `frameMs` is the loop waiting for its turn. */
    busyMs: number;
    /** Animation frames passed over waiting for the GPU; their time is in `frameMs` and in no system's. */
    gpuSkips: number;
}

/** A system still running, and what decides who may start beside it. */
interface InflightSystem {
    /** Its position in the sorted list — how a dependant recognises it. */
    index: number;
    access: SystemAccess;
    done: Promise<void>;
}

/** One plugin's {@link Plugin.activeWhen}, decided once a frame for all its systems. */
interface ActivityGate {
    readonly components: readonly AnyComponentDef[];
    /** Keeps it open with none of them left: work under way, or something still held (see activeWhile). */
    readonly busy?: () => boolean;
    frame: number;
    /** The world's structural version `present` was read at: until it moves, no query is asked. */
    version: number;
    open: boolean;
    /** Whether any of them existed when last decided: the frame after the last goes still runs. */
    present: boolean;
}

/** Open until the first frame that looks: what a build left behind gets its one run. */
const activityGate = (components: readonly AnyComponentDef[], busy?: () => boolean): ActivityGate =>
    ({ components, busy, frame: -1, version: -1, open: true, present: true });

interface SystemEntry {
    startupInvoked?: boolean;
    /** Skipped while the owning plugin's components are absent (see Plugin.activeWhen). */
    gate?: ActivityGate;
    system: SystemDef;
    runBefore?: string[];
    runAfter?: string[];
    runIf?: RunCondition;
    /** The owning plugin's name; running the system pets that subsystem's liveness watchdog. */
    subsystem?: string;
    /**
     * Came through the project bundle's drain: the set hot reload may swap. Not the same as having no subsystem:
     * engine systems added lazily outside a plugin build (the physics event bridge) have none either.
     */
    fromBundle?: boolean;
    /** Cost domain, from the building plugin or the door it came through. */
    domain: string;
}

/** Tells the two mistakes apart: a missing Schedule member arrives as `undefined`, swapped arguments as the system. */
function describeSchedule(value: unknown): string {
    if (value === undefined) return 'undefined (no such Schedule member?)';
    if (value === null) return 'null';
    if (typeof value === 'number' || typeof value === 'string') return JSON.stringify(value);
    const name = (value as { _name?: unknown } | null)?._name;
    if (typeof name === 'string') return `the system "${name}" (arguments the wrong way round?)`;
    return Object.prototype.toString.call(value);
}

// =============================================================================
// App
// =============================================================================


/** How early a capped frame may land and still count as on time: vsync jitter. */
const CAP_JITTER_MS = 1;
/**
 * How many animation frames in a row a loop that waits for the GPU passes over (`setWaitForGpu`). A host can report a
 * finished frame late; one skip keeps it at half the display's rate at worst, a fence that never answers included.
 */
const GPU_WAIT_MAX_SKIPS = 1;
/** One task-queue turn, so queued worker and timer work runs first. Not a timer, which a hidden page throttles to 1 s. */
function yieldToTasks(): Promise<void> {
    return new Promise((resolve) => {
        if (typeof MessageChannel !== 'function') { setTimeout(resolve, 0); return; }
        const channel = new MessageChannel();
        channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
        channel.port2.postMessage(0);
    });
}

export class App {
    private readonly world_: World;
    private readonly resources_: ResourceStorage;
    private readonly systems_ = new Map<Schedule, SystemEntry[]>();
    private runner_: SystemRunner | null = null;
    /** Not `runner_ !== null`: a compiled-systems install creates the runner before the first tick. */
    private booted_ = false;
    /** The compiled twins a build installed, or null where it made none. */
    private aot_: AotRuntime | null = null;
    private systemCounter_ = 0;
    private readonly templateToRuntime_ = new Map<symbol, symbol>();
    /** Set name -> runtime system names registered under that set, for dep expansion. */
    private readonly setMembership_ = new Map<string, string[]>();

    private running_ = false;
    private readonly executionHolds_ = new Set<object>();
    private executionEpoch_ = 0;
    private readonly executionObservers_: Array<(held: boolean) => void> = [];
    private loopVersion_ = 0;
    private queuedFrame_: number | null = null;
    /** Whether {@link queuedFrame_} is a timer (hidden + runInBackground) rather than a rAF id. */
    private queuedOnTimer_ = false;
    private runInBackground_ = false;
    private onVisibility_: (() => void) | null = null;
    /** Where frames come from instead of `requestAnimationFrame` (an XR session), or null. */
    private frameSource_: FrameSource | null = null;
    /** The source {@link queuedFrame_} was asked of, so it is cancelled where it was queued. */
    private queuedSource_: FrameSource | null = null;
    private frameInFlight_: Promise<void> | null = null;
    /** The one tick waiting for a frame in flight to finish: what every further tick asked for meanwhile answers with. */
    private queuedTick_: Promise<void> | null = null;
    private frameTiming_: FrameTiming | null = null;
    private lastTime_ = 0;
    private fixedTimestep_ = 1 / 60;
    private fixedAccumulator_ = 0;
    private maxDeltaTime_ = 0.25;
    private maxFixedSteps_ = 8;
    // Spiral-of-death guard: caps fixed-step catch-up per frame, so a sim too heavy for real time slows down
    // instead of freezing. The check follows a step, so the sim always advances.
    private fixedStepBudgetMs_ = 8;
    private targetFrameInterval_ = 0;
    private nextCapFrameAt_ = 0;
    /** When the loop began waiting for the GPU to finish the last frame; null while it is not waiting. */
    private gpuSkips_ = 0;
    private waitForGpu_ = false;

    private module_: ESEngineModule | null = null;
    private ownedCppRegistry_: CppRegistry | null = null;
    private pipeline_: RenderPipeline | null = null;
    private spineInitPromise_?: Promise<unknown>;
    private compiledInstallTail_: Promise<void> = Promise.resolve();
    private readonly installed_plugins_: Plugin[] = [];
    private readonly installedPluginSet_ = new Set<Plugin>();
    private readonly installedPluginNames_ = new Set<string>();
    // Per-App (per-realm) so isolated realms never alias; not a shared resource default.
    private readonly subsystems_ = new SubsystemRegistry();
    /** The plugin currently in build(), whose name its systems inherit. Null outside a build. */
    private buildingPlugin_: string | null = null;
    /** The cost domain of that plugin, which is its name unless it declared one. */
    private buildingDomain_: string | null = null;
    private buildingGate_: ActivityGate | null = null;
    /** Registration undo actions for the current build; nested builds own theirs. */
    private buildRollback_: Array<() => void> | null = null;
    private addingBundleSystems_ = false;
    // Null in headless and test apps; physics and spine gate themselves off it.
    private sideModules_: SideModuleHost | null = null;
    /** This App made the host, so quitting disposes it; one handed in is its maker's to end. */
    private ownsSideModules_ = false;
    private pluginsFinished_ = false;
    private readonly eventRegistry_ = new EventRegistry();
    private readonly sortedSystemsCache_ = new Map<Schedule, SystemEntry[]>();
    /** Transitive ordering, per schedule. Invalidated with the sort it follows. */
    private readonly dependencyCache_ = new Map<Schedule, Set<number>[]>();
    private error_handler_: ((error: unknown, systemName: string) => void) | null = null;
    private system_error_handler_: ((error: Error, systemName?: string) => 'continue' | 'pause') | null = null;
    private statsEnabled_ = false;
    private phaseTimings_: Map<string, number> | null = null;
    // Sub-frame CPU scopes inside a system, the JS sibling of ES_PROFILE_SCOPE. Null unless stats are on.
    private frameScopes_: Map<string, ScopeCost> | null = null;
    /** The system being run, so a scope opened inside one is filed under it. */
    private currentSystem_ = '';
    private readonly openScopes_: string[] = [];
    private frameObservers_: Array<(dtMs: number) => void> = [];
    private frame_paused_ = false;
    private user_paused_ = false;
    private step_pending_ = false;
    private steppedFrames_ = 0;
    private play_speed_ = 1.0;

    private constructor() {
        this.world_ = new World();
        this.resources_ = new ResourceStorage();

        for (const s of Object.values(Schedule)) {
            if (typeof s === 'number') {
                this.systems_.set(s, []);
            }
        }
    }

    static new(): App {
        return new App();
    }

    // =========================================================================
    // Plugins
    // =========================================================================

    getPlugin<T extends Plugin>(ctor: new (...args: any[]) => T): T | undefined {
        return this.installed_plugins_.find((p): p is T => p instanceof ctor);
    }

    /** Named plugins register in {@link addPlugin}; async plugins (physics) drive their own transitions. */
    get subsystems(): SubsystemRegistry {
        return this.subsystems_;
    }

    /** Where physics and spine fetch their wasm, so a realm wires its transport once. */
    get sideModules(): SideModuleHost | null {
        return this.sideModules_;
    }

    /** `owned`: the host was made for this App alone, so quitting disposes it; otherwise its maker does. */
    setSideModules(host: SideModuleHost, options?: { owned?: boolean }): void {
        this.sideModules_ = host;
        this.ownsSideModules_ = options?.owned === true;
    }

    addPlugins(plugins: Plugin[]): this {
        const sorted = this.sortPlugins(plugins);
        for (const plugin of sorted) {
            this.addPlugin(plugin);
        }
        return this;
    }

    addPlugin(plugin: Plugin): this {
        if (this.quitting_) throw new Error('Cannot install plugins while App.quit is running');
        if (this.installedPluginSet_.has(plugin)) return this;
        if (plugin.dependencies) {
            for (const dep of plugin.dependencies) {
                if (typeof dep === 'string') {
                    if (!this.installedPluginNames_.has(dep)) {
                        throw new Error(
                            `Plugin "${plugin.name ?? 'unknown'}" requires plugin "${dep}" which has not been installed`
                        );
                    }
                } else {
                    if (!this.hasResource(dep)) {
                        throw new Error(
                            `Plugin "${plugin.name ?? 'unknown'}" requires resource "${dep._name}" which has not been registered`
                        );
                    }
                }
            }
        }
        this.installedPluginSet_.add(plugin);
        this.installed_plugins_.push(plugin);
        if (plugin.name) {
            this.installedPluginNames_.add(plugin.name);
            // Observable from frame zero; string deps give the status UI cascade context.
            this.subsystems_.register(plugin.name, {
                dependsOn: plugin.dependencies?.filter(
                    (d): d is string => typeof d === 'string',
                ),
            });
        }
        const prevBuilding = this.buildingPlugin_;
        const prevDomain = this.buildingDomain_;
        const prevGate = this.buildingGate_;
        const prevRollback = this.buildRollback_;
        const rollback: Array<() => void> = [];
        const buildEpoch = this.quitEpoch_;
        this.buildRollback_ = rollback;
        this.buildingPlugin_ = plugin.name ?? null;
        this.buildingDomain_ = plugin.profileDomain ?? plugin.name ?? null;
        this.buildingGate_ = plugin.activeWhen?.length
            ? activityGate(plugin.activeWhen) : null;
        try {
            plugin.build(this);
            // A sync plugin is ready once build() returns; an async one already left `registered`.
            if (plugin.name && this.subsystems_.phaseOf(plugin.name) === 'registered') {
                this.subsystems_.transition(plugin.name, 'ready');
            }
            // A child installed inside this build remains provisional until the
            // enclosing build commits. Pre-existing plugins never reach here.
            prevRollback?.push(() => this.rollbackPluginBuild_(plugin, rollback, buildEpoch,
                'Enclosing plugin build failed'));
        } catch (e) {
            this.buildRollback_ = null;
            this.rollbackPluginBuild_(plugin, rollback, buildEpoch, e instanceof Error ? e.message : String(e));
            throw e;
        } finally {
            this.buildingPlugin_ = prevBuilding;
            this.buildingDomain_ = prevDomain;
            this.buildingGate_ = prevGate;
            this.buildRollback_ = prevRollback;
        }
        return this;
    }

    private rollbackPluginBuild_(plugin: Plugin, rollback: Array<() => void>, epoch: number, reason: string): void {
        this.installedPluginSet_.delete(plugin);
        const index = this.installed_plugins_.indexOf(plugin);
        if (index >= 0) this.installed_plugins_.splice(index, 1);
        if (plugin.name) {
            if (!this.installed_plugins_.some(p => p.name === plugin.name)) this.installedPluginNames_.delete(plugin.name);
            this.subsystems_.markError(plugin.name, reason);
        }
        // Child resources are released before their parent's, matching quit.
        // Withdraw systems even if resource cleanup throws.
        for (let i = rollback.length - 1; i >= 0 && this.quitEpoch_ === epoch; i--) {
            try { rollback[i](); } catch (rollbackError) {
                log.error('app', 'Failed plugin registration rollback error', rollbackError);
            }
        }
        // Already removed above: a cleanup that quits cannot clean this twice.
        try { if (index >= 0) plugin.cleanup?.(this); } catch (cleanupError) {
            log.error('app', 'Failed plugin build cleanup error', cleanupError);
        }
    }

    addEvent<T>(event: EventDef<T>): this {
        this.eventRegistry_.register(event);
        return this;
    }

    // =========================================================================
    // Systems
    // =========================================================================

    /** Whether a plugin's systems run this frame: some entity has one of its components, or had last frame. */
    private gateOpen_(gate: ActivityGate): boolean {
        const frame = this.hasResource(Time) ? this.getResource(Time).frameCount : 0;
        if (gate.frame === frame) return gate.open;
        const world = this.world;
        const version = world.getWorldVersion();
        let present = gate.present;
        if (gate.version !== version) {
            present = false;
            for (const c of gate.components) {
                // A core that compiled the component out keeps the plugin running, ungated.
                try {
                    if (world.queryEntities([c]).length > 0) { present = true; break; }
                } catch {
                    present = true;
                    break;
                }
            }
            gate.version = version;
        }
        gate.open = present || gate.present || gate.busy?.() === true;
        gate.present = present;
        gate.frame = frame;
        return gate.open;
    }

    private registeringDomain_(): string {
        if (this.buildingDomain_) return this.buildingDomain_;
        return this.addingBundleSystems_ ? DOMAIN_SCRIPTS : DOMAIN_UNATTRIBUTED;
    }

    /**
     * A miss means a non-Schedule: a missing member (`undefined`) or swapped arguments. esbuild bundles project
     * code without type checking, so these reach the App and must fail with a message naming both.
     */
    private scheduleBucket_(schedule: Schedule, systemName: string): SystemEntry[] {
        const bucket = this.systems_.get(schedule);
        if (bucket) return bucket;
        const valid = Object.entries(Schedule)
            .filter(([, v]) => typeof v === 'number')
            .map(([k, v]) => `${k} (${String(v)})`)
            .join(', ');
        throw new Error(
            `addSystemToSchedule("${systemName}"): ${describeSchedule(schedule)} is not a schedule. `
            + `Expected one of: ${valid}. `
            + `Check the Schedule member exists, and that the schedule comes before the system.`,
        );
    }

    /**
     * Registers `system` onto `schedule` with extra ordering. `profileDomain` attributes systems registered after
     * an async plugin build returns; otherwise the current build supplies it.
     */
    addSystemToSchedule(
        schedule: Schedule,
        system: SystemDef,
        options?: {
            runBefore?: string[]; runAfter?: string[]; runIf?: RunCondition; profileDomain?: string;
            /** Gates this system as Plugin.activeWhen gates a plugin; overrides the building plugin's gate. */
            activeWhen?: readonly AnyComponentDef[];
            /** With `activeWhen`: also runs while this answers true, for work that outlives its components. */
            activeWhile?: () => boolean;
        }
    ): this {
        const name = system._name || `System_${++this.systemCounter_}`;
        const scoped = rescopeSystem(system, name);
        this.registerSystemEntry_(schedule, system._id, {
            system: scoped,
            runBefore: mergeOrderingEdges(system._runBefore, options?.runBefore),
            runAfter: mergeOrderingEdges(system._runAfter, options?.runAfter),
            runIf: options?.runIf,
            subsystem: this.buildingPlugin_ ?? undefined,
            fromBundle: this.addingBundleSystems_ || undefined,
            domain: options?.profileDomain ?? this.registeringDomain_(),
            ...(options?.activeWhen?.length
                ? { gate: activityGate(options.activeWhen, options.activeWhile) }
                : this.buildingGate_ ? { gate: this.buildingGate_ } : {}),
        });
        this.sortedSystemsCache_.delete(schedule);
        this.dependencyCache_.delete(schedule);
        return this;
    }

    private registerSystemEntry_(schedule: Schedule, templateId: symbol, entry: SystemEntry): void {
        const bucket = this.scheduleBucket_(schedule, entry.system._name);
        const previous = this.templateToRuntime_.get(templateId);
        this.templateToRuntime_.set(templateId, entry.system._id);
        bucket.push(entry);
        this.buildRollback_?.push(() => {
            const live = this.systems_.get(schedule);
            const index = live?.indexOf(entry) ?? -1;
            if (index >= 0) live!.splice(index, 1);
            this.sortedSystemsCache_.delete(schedule);
            this.dependencyCache_.delete(schedule);
            this.runner_?.evict(entry.system._id);
            // A successful nested plugin may have registered the same template.
            if (this.templateToRuntime_.get(templateId) === entry.system._id) {
                if (previous === undefined) this.templateToRuntime_.delete(templateId);
                else this.templateToRuntime_.set(templateId, previous);
            }
        });
    }

    addSystem(system: SystemDef): this {
        return this.addSystemToSchedule(Schedule.Update, system);
    }

    /**
     * Registers systems drained from the project bundle, marking them as the set hot reload may swap: the drain
     * is the only boundary between user systems and lazily added engine ones.
     * @internal
     */
    addBundleSystems(entries: ReadonlyArray<{ schedule: number; system: SystemDef | SystemSet }>): this {
        this.addingBundleSystems_ = true;
        try {
            for (const e of entries) {
                // Expanded here, so hot reload still sees a flat list of user systems.
                if ((e.system as SystemSet)._kind === 'set') {
                    this.addSystemSetToSchedule(e.schedule as Schedule, e.system as SystemSet);
                } else {
                    this.addSystemToSchedule(e.schedule as Schedule, e.system as SystemDef);
                }
            }
        } finally {
            this.addingBundleSystems_ = false;
        }
        return this;
    }

    addStartupSystem(system: SystemDef): this {
        return this.addSystemToSchedule(Schedule.Startup, system);
    }

    /**
     * Swaps user system bodies in place, keeping the live World, from the re-imported bundle's `incoming` systems.
     * Returns false, changing nothing, when a user system was added, removed or renamed; the caller then reloads
     * fully. Plugin systems are never touched, and components resolve by name, so queries hit the live storage.
     */
    hotSwapSystems(incoming: ReadonlyArray<{ schedule: number; system: SystemDef }>): boolean {
        const bySchedule = new Map<Schedule, SystemDef[]>();
        for (const e of incoming) {
            const arr = bySchedule.get(e.schedule as Schedule);
            if (arr) arr.push(e.system);
            else bySchedule.set(e.schedule as Schedule, [e.system]);
        }
        const userEntries = (s: Schedule): SystemEntry[] =>
            (this.systems_.get(s) ?? []).filter((entry) => entry.fromBundle === true);

        // Startup is exempt: its live list is consumed when it runs while a re-import queues it again, and a
        // startup body only runs on a cold start anyway. Each rejection names the mismatch.
        for (const [schedule, defs] of bySchedule) {
            if (schedule === Schedule.Startup) continue;
            const live = userEntries(schedule);
            if (live.length !== defs.length) {
                log.info('hotReload', `structure: schedule ${Schedule[schedule]} has ${live.length} live user system(s) [${live.map((e) => e.system._name).join(', ')}] vs ${defs.length} incoming [${defs.map((d) => d._name || '(unnamed)').join(', ')}]`);
                return false;
            }
            for (let i = 0; i < live.length; i++) {
                if (!App.systemNamesCompatible(live[i].system._name, defs[i]._name)) {
                    log.info('hotReload', `structure: schedule ${Schedule[schedule]} system #${i} renamed "${live[i].system._name}" -> "${defs[i]._name || '(unnamed)'}"`);
                    return false;
                }
            }
        }
        // A schedule that had user systems the new bundle didn't re-add is structural.
        for (const [schedule, entries] of this.systems_) {
            if (schedule === Schedule.Startup) continue;
            if (!bySchedule.has(schedule) && entries.some((e) => e.fromBundle === true)) {
                log.info('hotReload', `structure: schedule ${Schedule[schedule]} lost its user systems in the new bundle`);
                return false;
            }
        }

        for (const [schedule, defs] of bySchedule) {
            if (schedule === Schedule.Startup) continue;
            const live = userEntries(schedule);
            for (let i = 0; i < live.length; i++) {
                const cur = live[i].system;
                live[i].system = { _id: cur._id, _params: defs[i]._params, _fn: defs[i]._fn, _name: cur._name };
            }
            this.sortedSystemsCache_.delete(schedule);
        this.dependencyCache_.delete(schedule);
        }
        return true;
    }

    /** Same system when the explicit names match, or both are auto-named (live `System_N`, unnamed re-import). */
    private static systemNamesCompatible(liveName: string, rawName: string): boolean {
        return /^System_\d+$/.test(liveName) ? rawName === '' : rawName === liveName;
    }

    /**
     * Each member gets the set's `runIf` and edges on top of its own, in listed order. Other systems may order
     * against the set's name, which expands to every member.
     */
    addSystemSetToSchedule(schedule: Schedule, set: SystemSet): this {
        const members: string[] = [];
        for (const sys of set._systems) {
            const name = sys._name || `System_${String(++this.systemCounter_)}`;
            members.push(name);

            const mergedRunBefore = mergeOrderingEdges(sys._runBefore, set._runBefore);
            const mergedRunAfter = mergeOrderingEdges(sys._runAfter, set._runAfter);
            const setCondition = set._runIf;
            const runIf: RunCondition | undefined = setCondition ? (() => setCondition()) : undefined;

            // The scoped name addSystemToSchedule would generate, so ordering lookups match.
            const scoped = rescopeSystem(sys, name);
            this.registerSystemEntry_(schedule, sys._id, {
                system: scoped,
                runBefore: mergedRunBefore,
                runAfter: mergedRunAfter,
                runIf,
                subsystem: this.buildingPlugin_ ?? undefined,
                domain: this.registeringDomain_(),
            });
        }
        this.sortedSystemsCache_.delete(schedule);
        this.dependencyCache_.delete(schedule);

        const existing = this.setMembership_.get(set._name);
        const membership = existing ? [...existing, ...members] : members;
        this.setMembership_.set(set._name, membership);
        this.buildRollback_?.push(() => {
            if (this.setMembership_.get(set._name) !== membership) return;
            if (existing) this.setMembership_.set(set._name, existing);
            else this.setMembership_.delete(set._name);
        });
        return this;
    }

    /** `addSystemSetToSchedule(Schedule.Update, set)`. */
    addSystemSet(set: SystemSet): this {
        return this.addSystemSetToSchedule(Schedule.Update, set);
    }

    removeSystem(systemId: symbol): boolean {
        const runtimeId = this.templateToRuntime_.get(systemId) ?? systemId;
        let removed = false;
        for (const [schedule, entries] of this.systems_) {
            const filtered = entries.filter(e => e.system._id !== runtimeId);
            if (filtered.length !== entries.length) {
                this.systems_.set(schedule, filtered);
                this.sortedSystemsCache_.delete(schedule);
        this.dependencyCache_.delete(schedule);
                removed = true;
            }
        }
        if (removed) {
            this.runner_?.evict(runtimeId);
            this.templateToRuntime_.delete(systemId);
        }
        return removed;
    }

    // =========================================================================
    // C++ Integration
    // =========================================================================

    /**
     * Binds the app to an engine core; a host (`esengine/wasm`) calls this before handing the App to a game.
     * `ownedRegistry` transfers ownership of a new instance, released on failure too; omit it when the host
     * owns the registry.
     * @internal
     */
    connectCpp(
        cppRegistry: CppRegistry,
        module?: ESEngineModule,
        options?: BridgeConnectOptions & { ownedRegistry?: boolean },
    ): this {
        if (this.quitting_) throw new Error('Cannot connect a registry while App.quit is releasing it');
        if (this.ownedCppRegistry_ && this.ownedCppRegistry_ !== cppRegistry) {
            throw new Error('Quit the App before replacing its owned registry');
        }
        // A failed connection releases a transferred instance, keeping the original diagnostic.
        try { this.world_.connectCpp(cppRegistry, module, options); }
        catch (error) {
            if (options?.ownedRegistry && this.ownedCppRegistry_ !== cppRegistry) {
                this.world_.disconnectCpp();
                try { cppRegistry.delete(); }
                catch (releaseError) { log.warn('app', 'Failed registry connection release error', releaseError); }
            }
            throw error;
        }
        if (options?.ownedRegistry) this.ownedCppRegistry_ = cppRegistry;

        if (module) {
            this.module_ = module;
        }

        return this;
    }

    /** @internal */
    get wasmModule(): ESEngineModule | null {
        return this.module_;
    }

    get pipeline(): RenderPipeline | null {
        return this.pipeline_;
    }

    setPipeline(pipeline: RenderPipeline): void {
        this.pipeline_ = pipeline;
    }

    get spineInitPromise(): Promise<unknown> | undefined {
        return this.spineInitPromise_;
    }

    set spineInitPromise(p: Promise<unknown> | undefined) {
        this.spineInitPromise_ = p;
    }

    async waitForPhysics(): Promise<void> {
        if (!this.hasResource(Physics2DRuntime)) {
            log.warn('app', 'No Physics2DPlugin installed, waitForPhysics() is a no-op');
            return;
        }
        const promise = this.getResource(Physics2DRuntime).initPromise;
        if (promise) await promise;
    }

    get isPhysicsReady(): boolean {
        return this.hasResource(Physics2DRuntime)
            && this.getResource(Physics2DRuntime).module != null;
    }

    // =========================================================================
    // World Access
    // =========================================================================

    get world(): World {
        return this.world_;
    }

    /**
     * Runs a build's compiled twins instead of the closures. Call before any component is pooled, so rows live in
     * the memory the module reads. Refuses a mismatch: wrong offsets read another field silently.
     * @experimental
     */
    async useCompiledSystems(opts: {
        readonly host: AotHost;
        readonly manifest: AotManifest;
        readonly wasm: BufferSource;
    }): Promise<void> {
        const installation = this.reserveCompiledInstall_();
        await installation.ready;
        try {
            const epoch = installation.epoch;
            this.checkCompiledInstallEpoch_(epoch);
            await this.installWasmCompiled_(opts.host, opts.wasm, opts.manifest, epoch);
        } finally {
            installation.done();
        }
    }

    private async installWasmCompiled_(
        host: AotHost, wasm: string | BufferSource, manifest: AotManifest, epoch: number, ensureRunner = false,
    ): Promise<number> {
        this.ensureTime_();
        const runtime = await prepareAot({
            world: this.world_, host, wasm, manifest,
            beforeCommit: () => this.checkCompiledInstallEpoch_(epoch),
            resources: name => this.getResourceByName(name) as Readonly<Record<string, unknown>> | undefined,
            ...this.compiledWorldAccess_(),
        });
        if (epoch !== this.quitEpoch_) {
            runtime.dispose?.();
            throw new Error('Compiled systems installation was cancelled by App.quit');
        }
        if (ensureRunner) this.ensureRunner_();
        this.commitCompiledRuntime_(runtime, epoch);
        return runtime.systems.size;
    }

    /** What compiled code reaches of this world on either road: a Commands for a deferred call, the event buses. */
    private compiledWorldAccess_(): { commands: () => CommandsInstance; events: EventBusAccess } {
        return {
            commands: () => new CommandsInstance(this.world_, this.resources_),
            events: name => {
                const def = eventNamed(name);
                if (!def) return undefined;
                const bus = this.eventRegistry_.getBus(def);
                return { read: () => bus.getReadBuffer(), send: payload => bus.send(payload) };
            },
        };
    }

    private reserveCompiledInstall_(): { ready: Promise<void>; done(): void; epoch: number } {
        const ready = this.compiledInstallTail_;
        let done!: () => void;
        this.compiledInstallTail_ = new Promise<void>(resolve => { done = resolve; });
        return { ready, done, epoch: this.quitEpoch_ };
    }

    private checkCompiledInstallEpoch_(epoch: number): void {
        if (this.quitting_ || epoch !== this.quitEpoch_) {
            throw new Error('Compiled systems installation was cancelled by App.quit');
        }
    }

    private commitCompiledRuntime_(runtime: AotRuntime, epoch: number): void {
        const previous = this.aot_;
        try { this.runner_?.useAot(runtime); }
        catch (error) {
            try { this.runner_?.useAot(previous); } catch (restoreError) { log.warn('app', 'Compiled dispatch restore error', restoreError); }
            try { runtime.dispose?.(); } catch (releaseError) { log.warn('app', 'Compiled installation cleanup error', releaseError); }
            throw error;
        }
        this.aot_ = runtime;
        try { previous?.dispose?.(); } catch (releaseError) { log.warn('app', 'Compiled runtime replacement cleanup error', releaseError); }
        this.checkCompiledInstallEpoch_(epoch);
    }

    /**
     * `installed` without `calls` rising means the module loaded but nothing dispatched to it, which no
     * differential test can see.
     * @experimental
     */
    get compiledSystems(): { readonly installed: readonly string[]; readonly calls: number } {
        return {
            installed: this.aot_?.systems.names() ?? [],
            calls: this.aot_?.systems.calls ?? 0,
        };
    }

    // =========================================================================
    // Configuration
    // =========================================================================

    setFixedTimestep(timestep: number): this {
        this.fixedTimestep_ = timestep;
        return this;
    }

    /** The fixed-update timestep (seconds) — the FixedUpdate / physics cadence. */
    getFixedTimestep(): number {
        return this.fixedTimestep_;
    }

    setMaxDeltaTime(v: number): this {
        this.maxDeltaTime_ = v;
        return this;
    }

    setMaxFixedSteps(v: number): this {
        this.maxFixedSteps_ = v;
        return this;
    }

    onError(handler: (error: unknown, systemName: string) => void): this {
        this.error_handler_ = handler;
        return this;
    }

    onSystemError(handler: (error: Error, systemName?: string) => 'continue' | 'pause'): this {
        this.system_error_handler_ = handler;
        return this;
    }

    onWasmError(handler: (error: unknown, context: string) => void): this {
        setWasmErrorHandler(handler);
        return this;
    }

    /** Pause simulation time and ordinary systems; presentation opt-ins and Last still run. */
    setPaused(paused: boolean): void {
        this.user_paused_ = paused;
    }

    isPaused(): boolean {
        return this.user_paused_ || isAppHostPaused(this);
    }

    stepFrame(): void {
        if (this.isExecutionHeld()) return;
        this.step_pending_ = true;
    }

    setPlaySpeed(speed: number): void {
        this.play_speed_ = Math.max(0.1, Math.min(4.0, speed));
    }

    setTargetFrameRate(fps: number): void {
        this.targetFrameInterval_ = fps > 0 ? 1000 / fps : 0;
        this.nextCapFrameAt_ = 0;
        // A native host runs its own display loop, so it holds the cap and tells the OS.
        (globalThis as { es_setTargetFrameRate?: (fps: number) => void }).es_setTargetFrameRate?.(fps > 0 ? fps : 0);
    }

    /**
     * Starts a frame only once the GPU finished the last, skipping at most one animation frame. Off by default:
     * it costs frame rate when the GPU is behind, but on it stops frames queueing ahead, which delays input.
     */
    setWaitForGpu(on: boolean): void {
        this.waitForGpu_ = on;
    }

    /**
     * Keeps simulating while the page is hidden, where a browser stops `requestAnimationFrame`; an editor's Play
     * wants this, a shipped game does not. Hidden, the loop runs on a timer at the frame cap (60 fps uncapped).
     */
    setRunInBackground(on: boolean): void {
        this.runInBackground_ = on;
        if (typeof document === 'undefined') return;
        if (on && !this.onVisibility_) {
            // A rAF queued just before the page hid never fires: move it to the timer.
            this.onVisibility_ = () => {
                if (this.queuedFrame_ === null || this.queuedOnTimer_ || this.queuedSource_ || document.visibilityState !== 'hidden') return;
                this.cancelQueuedFrame_();
                this.queueLoopFrame_();
            };
            document.addEventListener('visibilitychange', this.onVisibility_);
        } else if (!on && this.onVisibility_) {
            document.removeEventListener('visibilitychange', this.onVisibility_);
            this.onVisibility_ = null;
        }
    }

    /**
     * Takes frames from `source` (an XR session) instead of the page, or the page again with null, without a
     * frame drawn twice or lost. Page visibility is ignored meanwhile: the page may be hidden while the headset
     * shows it. @experimental
     */
    setFrameSource(source: FrameSource | null): void {
        if (this.frameSource_ === source) return;
        this.cancelQueuedFrame_();
        this.frameSource_ = source;
        if (this.running_) this.queueLoopFrame_();
    }

    /** Cancels the queued frame wherever it was asked: timer, page or source. */
    private cancelQueuedFrame_(): void {
        if (this.queuedFrame_ !== null) {
            if (this.queuedSource_) this.queuedSource_.cancel(this.queuedFrame_);
            else if (this.queuedOnTimer_) clearTimeout(this.queuedFrame_);
            else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.queuedFrame_);
        }
        this.queuedFrame_ = null;
        this.queuedSource_ = null;
        this.queuedOnTimer_ = false;
    }

    getRunInBackground(): boolean {
        return this.runInBackground_;
    }

    getTargetFrameRate(): number {
        return this.targetFrameInterval_ > 0 ? 1000 / this.targetFrameInterval_ : 0;
    }

    getPlaySpeed(): number {
        return this.play_speed_;
    }

    // =========================================================================
    // Stats
    // =========================================================================

    enableStats(): this {
        this.statsEnabled_ = true;
        this.phaseTimings_ = new Map();
        this.frameScopes_ = new Map();
        this.runner_?.setTimingEnabled(true);
        return this;
    }

    getSystemTimings(): ReadonlyMap<string, number> | null {
        return this.runner_?.getTimings() ?? null;
    }

    getPhaseTimings(): ReadonlyMap<string, number> | null {
        return this.phaseTimings_;
    }

    /** @experimental The last completed frame's clock readings; see {@link FrameTiming}. */
    getFrameTiming(): Readonly<FrameTiming> | null {
        return this.frameTiming_;
    }

    /** Frames requested by stepping controls, excluded from wall-clock FPS windows. */
    getSteppedFrameCount(): number {
        return this.steppedFrames_;
    }

    /** This frame's {@link measureFrameScope} scopes by name (the profiler's `js.*` rows). Null when stats are off. */
    getFrameScopes(): ReadonlyMap<string, number> | null {
        if (!this.frameScopes_) return null;
        const flat = new Map<string, number>();
        for (const [name, scope] of this.frameScopes_) flat.set(name, scope.ms);
        return flat;
    }

    /** This frame's costs with domain and parent attribution, for `buildFrameProfile`. Null when stats are off. */
    getFrameCosts(): FrameCosts | null {
        if (!this.frameScopes_) return null;
        const timings = this.runner_?.getTimings();
        const domains = new Map<string, string>();
        for (const entries of this.systems_.values()) {
            for (const entry of entries) domains.set(entry.system._name, entry.domain);
        }
        const queryCosts = this.runner_?.getQueryCosts();
        const systems: SystemCost[] = [];
        for (const [name, ms] of timings ?? []) {
            const query = queryCosts?.get(name);
            systems.push({
                name,
                ms,
                domain: domains.get(name) ?? DOMAIN_UNATTRIBUTED,
                ...(query ? { query } : {}),
            });
        }
        return { systems, scopes: [...this.frameScopes_.values()] };
    }

    /**
     * Times `fn` as a named sub-frame scope, accumulated per frame; a passthrough when stats are off.
     * `remainder: 'wait'` marks the time left after native scopes as blocking (a swapchain wait, an await),
     * which the profiler keeps out of cost totals.
     */
    measureFrameScope<T>(name: string, fn: () => T, options?: { remainder?: ScopeRemainder }): T {
        const scopes = this.frameScopes_;
        if (!scopes) return fn();
        const parent = this.openScopes_[this.openScopes_.length - 1];
        this.openScopes_.push(name);
        const t0 = performance.now();
        try {
            return fn();
        } finally {
            const elapsed = performance.now() - t0;
            this.openScopes_.pop();
            const prev = scopes.get(name);
            scopes.set(name, {
                name,
                ms: (prev?.ms ?? 0) + elapsed,
                system: prev?.system ?? this.currentSystem_,
                remainder: options?.remainder ?? 'work',
                ...(parent !== undefined ? { parent } : {}),
            });
        }
    }

    /** Called at each frame's end with final timings; a broadcast, so watchers do not displace each other. */
    onFrameEnd(fn: (dtMs: number) => void): () => void {
        this.frameObservers_ = [...this.frameObservers_, fn];
        return () => {
            const i = this.frameObservers_.indexOf(fn);
            if (i >= 0) this.frameObservers_ = this.frameObservers_.filter((_, at) => at !== i);
        };
    }

    getEntityCount(): number {
        return this.world_.entityCount();
    }

    // =========================================================================
    // Resource Access
    // =========================================================================

    insertResource<T>(resource: ResourceDef<T>, value: T): this {
        this.resources_.insert(resource, value);
        return this;
    }

    getResource<T>(resource: ResourceDef<T>): T {
        return this.resources_.get(resource);
    }

    hasResource<T>(resource: ResourceDef<T>): boolean {
        return this.resources_.has(resource);
    }

    /** @internal Observe the current explicit value and its replacements synchronously, including before the first frame. */
    onResourceChange<T>(resource: ResourceDef<T>, observer: (value: T | undefined) => void): () => void {
        return this.resources_.onChange(resource, observer);
    }

    getResourceByName(name: string): unknown | undefined {
        // The storage learns a name on insert, yet `get` materialises a declared one at its default, which an
        // interpreted system reads; the AOT handshake must see it too.
        const def = builtinResource(name) ?? this.resources_.getByName(name) ?? declaredResource(name);
        return def ? this.resources_.get(def) : undefined;
    }

    getResourceChangeTick(name: string): number {
        const def = this.resources_.getByName(name);
        return def ? this.resources_.getChangeTick(def) : 0;
    }

    getRegisteredResourceNames(): string[] {
        return this.resources_.getRegisteredNames();
    }

    /** Every `[name, value]`, including slots only a read materialised, unlike {@link getRegisteredResourceNames}. */
    getResourceEntries(): Array<[string, unknown]> {
        return this.resources_.entries();
    }

    // =========================================================================
    // Scene Management
    // =========================================================================

    registerScene(config: SceneConfig): this {
        this.getResource(SceneManager).register(config);
        return this;
    }

    setInitialScene(name: string): this {
        this.getResource(SceneManager).setInitial(name);
        return this;
    }

    // =========================================================================
    // Compiled systems (AOT)
    // =========================================================================

    /** Zero unless a build installed twins: what tells a shipped AOT build from an interpreted one. */
    get compiledSystemCount(): number {
        return this.aot_?.systems.size ?? 0;
    }

    /**
     * Installs a build's compiled twins and returns how many. Call before any component exists: a twin reads rows
     * in the engine's memory and refuses rows allocated elsewhere or a module built for other offsets.
     */
    async installCompiledSystems(
        source: string | BufferSource, manifest: AotManifest,
    ): Promise<number> {
        const installation = this.reserveCompiledInstall_();
        await installation.ready;
        try {
            const epoch = installation.epoch;
            this.checkCompiledInstallEpoch_(epoch);
            // The host decides the road: a library-loading host packs the rows itself.
            const native = this.installNative_(source, manifest);
            if (native !== null) return native;
            const wasm = source;
            const module = this.module_;
            if (!module) {
                throw new Error('installCompiledSystems: this App has no engine module, and a compiled '
                    + 'system reads the memory of one');
            }
            const memory = module.wasmMemory;
            // A wasm2js engine has an ArrayBuffer, not a Memory, which a twin cannot import. Not an error: every
            // system keeps running interpreted.
            if (memory && (typeof WebAssembly === 'undefined' || !(memory instanceof WebAssembly.Memory))) {
                log.info('runtime', 'AOT: this engine runs without WebAssembly, so its compiled systems stay interpreted');
                return 0;
            }
            if (!memory) {
                throw new Error('installCompiledSystems: this engine artifact does not export '
                    + "'wasmMemory', so there is no memory for the module to import — rebuild the engine");
            }
            // Read through, not captured: emscripten replaces the heap view when the heap grows.
            const host: AotHost = {
                allocatorIdentity: module,
                memory,
                _malloc: (size: number) => module._malloc(size),
                _free: (ptr: number) => module._free(ptr),
                get HEAPU8(): Uint8Array { return module.HEAPU8; },
            };
            return await this.installWasmCompiled_(host, wasm, manifest, epoch, true);
        } finally {
            installation.done();
        }
    }

    /** The same, for a native host that loads a library; null on every other host. */
    private installNative_(module: string | BufferSource, manifest: AotManifest): number | null {
        if (typeof module !== 'string') return null;
        const bindings = nativeAotBindings();
        const heap = createNativeHeap();
        if (bindings === null || heap === null) return null;
        this.ensureTime_();
        const epoch = this.quitEpoch_;
        const runtime = installNativeAot({
            world: this.world_,
            runner: this.ensureRunner_(),
            modulePath: module,
            manifest,
            heap,
            bindings,
            resources: (name: string) => this.getResourceByName(name) as
                Readonly<Record<string, unknown>> | undefined,
            ...this.compiledWorldAccess_(),
        });
        if (runtime === null) return 0;
        if (epoch !== this.quitEpoch_) {
            runtime.dispose?.();
            this.runner_?.useAot(this.aot_);
            throw new Error('Compiled systems installation was cancelled by App.quit');
        }
        this.commitCompiledRuntime_(runtime, epoch);
        return runtime.systems.size;
    }

    // =========================================================================
    // Run
    // =========================================================================

    async tick(delta: number): Promise<void> {
        if (this.isExecutionHeld()) return;
        const epoch = this.executionEpoch_;
        // One frame at a time: a frame awaits between schedules, and interleaving two opens two renderer frames and
        // corrupts the heap. Ticks asked for meanwhile collapse into one that runs after the frame in flight.
        if (this.frameInFlight_) {
            if (this.queuedTick_) return this.queuedTick_;
            const queued = (async () => {
                while (this.frameInFlight_) await this.frameInFlight_.catch(() => undefined);
                this.queuedTick_ = null;
                return this.tick(delta);
            })();
            this.queuedTick_ = queued;
            return queued;
        }
        if (epoch !== this.executionEpoch_ || this.isExecutionHeld()) return;
        this.frame_paused_ = false;
        this.boot_();

        await this.flushStartupSystems_();
        if (epoch !== this.executionEpoch_ || this.isExecutionHeld() || this.frameInFlight_) {
            if (this.frameInFlight_) return this.tick(delta);
            return;
        }
        const frame = this.runFrame_(delta);
        this.frameInFlight_ = frame;
        try { await frame; }
        finally { if (this.frameInFlight_ === frame) this.frameInFlight_ = null; }
    }

    /** Hold frame execution without changing the game's own pause state. */
    holdExecution(): () => void {
        const owner = {}, quitEpoch = this.quitEpoch_;
        const first = this.executionHolds_.size === 0;
        this.executionHolds_.add(owner);
        if (first) {
            this.executionEpoch_++;
            this.frame_paused_ = true;
            this.invalidateLoop_();
            if (this.hasResource(Input)) setInputExecutionHeld(this.getResource(Input), this, true);
            this.notifyExecution_();
        }
        return () => {
            if (quitEpoch !== this.quitEpoch_ || !this.executionHolds_.delete(owner) || this.executionHolds_.size) return;
            if (this.hasResource(Input)) setInputExecutionHeld(this.getResource(Input), this, false);
            this.notifyExecution_();
            if (this.isExecutionHeld()) return;
            const version = this.loopVersion_;
            // An interrupted asynchronous frame settles before another frame starts.
            void (this.frameInFlight_ ?? Promise.resolve()).then(() => {
                if (!this.running_ || this.isExecutionHeld() || version !== this.loopVersion_) return;
                this.lastTime_ = platformNow();
                if (typeof requestAnimationFrame === 'function') this.queueLoopFrame_();
                else void this.mainLoop();
            });
        };
    }

    isExecutionHeld(): boolean { return this.executionHolds_.size > 0; }

    /** Observe execution holds, including the initial state. Media/timer owners can cooperate here. */
    onExecutionChange(callback: (held: boolean) => void): () => void {
        this.executionObservers_.push(callback);
        this.callExecutionObserver_(callback);
        return () => {
            const index = this.executionObservers_.indexOf(callback);
            if (index >= 0) this.executionObservers_.splice(index, 1);
        };
    }

    private notifyExecution_(): void {
        for (const callback of [...this.executionObservers_]) {
            this.callExecutionObserver_(callback);
        }
    }

    private callExecutionObserver_(callback: (held: boolean) => void): void {
        try {
            const result: unknown = callback(this.isExecutionHeld());
            if (result instanceof Promise) void result.catch(error => log.error('app', 'Execution observer error', error));
        } catch (error) { log.error('app', 'Execution observer error', error); }
    }

    /**
     * Advances exactly `frames` frames of `dt` seconds with the rAF loop held off, reproducibly even in a
     * throttled background tab. A paused app still steps; the pause and loop are restored afterwards, with the
     * clock re-based so the first resumed frame does not get the whole excursion as its delta.
     */
    async stepFrames(frames = 1, dt = 1 / 60): Promise<void> {
        if (this.isExecutionHeld()) return;
        const executionEpoch = this.executionEpoch_, quitEpoch = this.quitEpoch_;
        const previousStep = this.step_pending_;
        const wasRunning = this.running_;
        const wasPaused = this.user_paused_;
        this.invalidateLoop_();
        const version = this.loopVersion_;
        this.running_ = false;
        try {
            await this.frameInFlight_;
            this.user_paused_ = false;
            for (let i = 0; i < frames; i++) {
                if (this.isExecutionHeld() || executionEpoch !== this.executionEpoch_) break;
                this.step_pending_ = true; await this.tick(dt);
                // A task-queue turn between frames lets worker replies in, as in a running game; microtasks alone
                // would stall worker-backed work (the water bake) however many frames were stepped.
                if (i + 1 < frames) await yieldToTasks();
            }
        } finally {
            if (quitEpoch === this.quitEpoch_) {
                this.user_paused_ = wasPaused;
                if (executionEpoch !== this.executionEpoch_ || this.isExecutionHeld()) this.step_pending_ = previousStep;
            }
            if (wasRunning && quitEpoch === this.quitEpoch_
                && (version === this.loopVersion_ || executionEpoch !== this.executionEpoch_)) {
                this.lastTime_ = platformNow();
                this.running_ = true;
                // Resumed on the next animation frame: one begun in this call's microtask drain would swallow the
                // input edge a caller injects on return.
                if (!this.isExecutionHeld()) {
                    if (typeof requestAnimationFrame === 'function') this.queueLoopFrame_();
                    else void this.mainLoop();
                }
            }
        }
    }

    async run(): Promise<void> {
        if (this.running_) {
            return;
        }

        this.running_ = true;
        if (this.isExecutionHeld()) return;
        const version = this.loopVersion_;
        this.frame_paused_ = false;
        try {
            this.boot_();
            await this.flushStartupSystems_();
            if (!this.running_ || this.isExecutionHeld() || version !== this.loopVersion_) return;

            this.lastTime_ = platformNow();
            // The host can step or stop an in-flight first frame after run() returns.
            void this.mainLoop();
        } catch (error) {
            // Emscripten can transfer control to the loop with this literal.
            if (error === 'unwind') return;
            if (version === this.loopVersion_) {
                this.running_ = false;
                this.invalidateLoop_();
            }
            throw error;
        }
    }

    private invalidateLoop_(): void {
        this.loopVersion_++;
        this.cancelQueuedFrame_();
    }

    private queueLoopFrame_(): void {
        if (this.isExecutionHeld() || this.queuedFrame_ !== null) return;
        const version = this.loopVersion_;
        const source = this.frameSource_;
        if (source) {
            this.queuedOnTimer_ = false;
            this.queuedSource_ = source;
            this.queuedFrame_ = source.request((time) => {
                if (version !== this.loopVersion_) return;
                this.queuedFrame_ = null;
                this.queuedSource_ = null;
                void this.mainLoop(time, version);
            });
            return;
        }
        if (typeof requestAnimationFrame !== 'function') return;
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (hidden && this.runInBackground_) {
            // No rAF arrives for a hidden document; a timer at the frame cadence does.
            this.queuedOnTimer_ = true;
            this.queuedFrame_ = setTimeout(() => {
                if (version !== this.loopVersion_) return;
                this.queuedFrame_ = null;
                void this.mainLoop(platformNow(), version);
            }, this.targetFrameInterval_ > 0 ? this.targetFrameInterval_ : 1000 / 60) as unknown as number;
            return;
        }
        this.queuedOnTimer_ = false;
        this.queuedFrame_ = requestAnimationFrame((time) => {
            if (version !== this.loopVersion_) return;
            this.queuedFrame_ = null;
            return this.mainLoop(time, version);
        });
    }

    private mainLoop = async (rafTime?: number, version = this.loopVersion_): Promise<void> => {
        if (!this.running_ || this.isExecutionHeld() || version !== this.loopVersion_) {
            return;
        }

        // The rAF timestamp (the vsync drawn for), not callback entry, whose jitter would judder motion.
        const currentTime = typeof rafTime === 'number' && rafTime > 0 ? rafTime : platformNow();

        // setWaitForGpu: a frame started while the GPU is busy only queues behind it, delaying input.
        const paced = this.frameSource_ !== null;
        // Not under a frame source (a headset): it paces its own frames, and one passed on is a frame it shows nothing new in.
        if (this.waitForGpu_ && !paced && this.gpuSkips_ < GPU_WAIT_MAX_SKIPS && Renderer.framePending()) {
            this.gpuSkips_++;
            this.queueLoopFrame_();
            return;
        }
        const deltaMs = currentTime - this.lastTime_;

        // A cadence, not a minimum gap: a gap measured frame to frame loses to jitter (30 fps on 60 Hz ran at 24).
        if (this.targetFrameInterval_ > 0 && !paced) {
            const early = this.nextCapFrameAt_ - currentTime;
            // Due more than one interval ahead means another clock: a mini-game host counts platformNow() and rAF
            // timestamps from different origins, and waiting for that time would hold every later frame.
            const otherClock = early > this.targetFrameInterval_ + CAP_JITTER_MS;
            if (early > CAP_JITTER_MS && !otherClock) {
                this.queueLoopFrame_();
                return;
            }
            // More than a frame behind (a stall, a hidden page), or on another clock: the cadence restarts here.
            this.nextCapFrameAt_ = otherClock || -early > this.targetFrameInterval_
                ? currentTime + this.targetFrameInterval_
                : this.nextCapFrameAt_ + this.targetFrameInterval_;
        }

        this.lastTime_ = currentTime;

        // Never negative: the first frame after run()/stepFrames can meet two clocks with different origins.
        const rawDelta = Math.max(0, Math.min(deltaMs / 1000, this.maxDeltaTime_));
        const delta = rawDelta * this.play_speed_;

        this.frame_paused_ = false;
        this.boot_();
        await this.flushStartupSystems_();
        if (!this.running_ || this.isExecutionHeld() || version !== this.loopVersion_) return;
        // A tick a tool asked for is mid-frame: wait for the next animation frame rather than run beside it.
        if (this.frameInFlight_) {
            this.queueLoopFrame_();
            return;
        }
        const frame = this.runFrame_(delta, Math.max(0, deltaMs));
        this.frameInFlight_ = frame;
        try { await frame; }
        finally { if (this.frameInFlight_ === frame) this.frameInFlight_ = null; }

        if (this.running_ && version === this.loopVersion_) this.queueLoopFrame_();
    };

    private quitting_ = false;
    private quitEpoch_ = 0;
    private life_: AbortHandle = createAbort();

    /**
     * Aborted when this App quits, so long work (a scene load, a fetch) stops instead of carrying on into a
     * released App. An App used again after quit gets a fresh signal.
     */
    get signal(): AbortSignal {
        return this.life_.signal;
    }

    quit(options?: { keepRenderer?: boolean }): void {
        if (this.quitting_) return;
        this.quitting_ = true;
        this.quitEpoch_++;
        const life = this.life_;
        this.life_ = createAbort();
        try { this.quit_(options); }
        finally {
            this.quitting_ = false;
            life.abort(Object.assign(new Error('The App quit'), { name: 'AbortError' }));
        }
    }

    private quit_(options?: { keepRenderer?: boolean }): void {
        this.executionEpoch_++;
        this.executionHolds_.clear();
        if (this.hasResource(Input)) setInputExecutionHeld(this.getResource(Input), this, false);
        this.invalidateLoop_();
        this.setRunInBackground(false);
        this.running_ = false;

        for (let i = this.installed_plugins_.length - 1; i >= 0; i--) {
            try { this.installed_plugins_[i].cleanup?.(this); } catch (e) {
                log.error('app', 'Plugin cleanup error', e);
            }
        }
        this.installed_plugins_.length = 0;
        this.executionObservers_.length = 0;
        this.installedPluginSet_.clear();
        this.installedPluginNames_.clear();

        clearWorldDrawCallbacks(this.world_);

        for (const entity of this.world_.getAllEntities()) {
            try { this.world_.despawn(entity); } catch (e) { log.warn('app', 'Shutdown despawn error', e); }
        }
        try { releaseRuntimeAssets(this); }
        catch (e) { log.warn('app', 'Shutdown asset release error', e); }
        const aot = this.aot_;
        this.aot_ = null;
        this.runner_?.useAot(null);
        try { aot?.dispose?.(); }
        catch (e) { log.warn('app', 'Shutdown compiled-runtime release error', e); }
        try { this.world_.releaseScriptPools(); }
        catch (e) { log.warn('app', 'Shutdown script-pool release error', e); }
        this.world_.disconnectCpp();
        const ownedRegistry = this.ownedCppRegistry_;
        this.ownedCppRegistry_ = null;
        try { ownedRegistry?.delete(); }
        catch (e) { log.warn('app', 'Shutdown registry release error', e); }
        // After the plugins, which may still have asked it for something on their way out.
        const modules = this.ownsSideModules_ ? this.sideModules_ : null;
        this.ownsSideModules_ = false;
        try { modules?.dispose?.(); }
        catch (e) { log.warn('app', 'Shutdown module-host release error', e); }

        for (const [, entries] of this.systems_) {
            entries.length = 0;
        }
        this.sortedSystemsCache_.clear();
        this.dependencyCache_.clear();
        this.templateToRuntime_.clear();
        this.systemCounter_ = 0;

        this.pipeline_ = null;
        this.runner_ = null;
        this.booted_ = false;
        this.aot_ = null;
        // Shut the C++ context down, or it leaks its GPU subsystems and a later init reuses a stale singleton.
        // `keepRenderer` skips it: hot reload rebuilds the App over the live module and renderer.
        if (!options?.keepRenderer) {
            this.module_?.shutdownRenderer?.();
            this.module_ = null;
        }
    }

    // =========================================================================
    // Internal
    // =========================================================================

    /** Made on demand; once-per-app work lives in `boot_`, so an early caller does not consume the boot. */
    private ensureRunner_(): SystemRunner {
        if (!this.runner_) {
            this.runner_ = new SystemRunner(this.world_, this.resources_, this.eventRegistry_);
            // Twins installed on a fresh App, before there was a runner to take them.
            if (this.aot_) {
                this.runner_.useAot(this.aot_);
            }
            if (this.statsEnabled_) {
                this.runner_.setTimingEnabled(true);
            }
        }
        return this.runner_;
    }

    /** Before the first frame, since a compiled twin declaring `Res(Time)` is refused if Time does not exist yet. */
    private ensureSpeculation_(): void {
        if (this.resources_.has(Speculation)) return;
        this.resources_.insert(Speculation, new SpeculationInstance(this.world, this.resources_, this.eventRegistry_));
    }

    private ensureTime_(): void {
        if (this.resources_.has(Time)) return;
        this.resources_.insert(Time, { delta: 0, elapsed: 0, frameCount: 0, fixedDelta: this.fixedTimestep_, fixedAlpha: 0, fixedTick: 0, scale: 1, unscaledDelta: 0 });
        this.ensureSpeculation_();
    }

    /** Once per app, entering the first frame: the clock, and the plugins' last chance to add systems. */
    private boot_(): void {
        this.ensureRunner_();
        if (this.booted_) return;
        this.booted_ = true;
        this.ensureTime_();
        this.finishPlugins_();
    }

    private async runFrame_(delta: number, frameMs = delta * 1000): Promise<void> {
        if (this.isExecutionHeld()) return;
        const executionEpoch = this.executionEpoch_;
        const current = () => !this.isExecutionHeld() && executionEpoch === this.executionEpoch_;
        const frameClock = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance : null;
        const frameStart = frameClock ? frameClock.now() : 0;
        this.subsystems_.beginFrame(frameStart);
        this.runner_?.clearTimings();
        this.phaseTimings_?.clear();
        this.frameScopes_?.clear();
        this.eventRegistry_.swapAll();
        this.world_.advanceTick();
        this.updateTime(delta);
        this.world_.resetQueryPool();
        this.frame_paused_ = false;

        if (this.isPaused() && !this.step_pending_) {
            await this.runSchedule(Schedule.First, executionEpoch, true);
            await this.runSchedule(Schedule.PreUpdate, executionEpoch, true);
            await this.runSchedule(Schedule.Update, executionEpoch, true);
            await this.runSchedule(Schedule.PostUpdate, executionEpoch, true);
            await this.runSchedule(Schedule.Last, executionEpoch);
        } else {
            await this.runSchedule(Schedule.First, executionEpoch);
            if (!current()) return;

            // The scaled delta, so Time.scale = 0 stops fixed steps (and physics) too.
            this.fixedAccumulator_ += this.resources_.get(Time).delta;
            let fixedSteps = 0;
            // Edge mirrors persist until a fixed step consumes them, so a press is neither lost on a short frame
            // nor replayed on a catch-up one. Null without an input plugin.
            const input = this.resources_.has(Input) ? this.resources_.get(Input) : null;
            // performance.now(), not platformNow, so the guard needs no platform init; without it the step cap
            // still applies.
            const perf = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance : null;
            const fixedStart = perf ? perf.now() : 0;
            while (this.fixedAccumulator_ >= this.fixedTimestep_ && fixedSteps < this.maxFixedSteps_) {
                this.fixedAccumulator_ -= this.fixedTimestep_;
                // One 1-based tick number per fixed step: the time axis netcode stamps packets with.
                this.resources_.get(Time).fixedTick++;
                input?.beginFixedStep();
                await this.runSchedule(Schedule.FixedPreUpdate, executionEpoch);
                await this.runSchedule(Schedule.FixedUpdate, executionEpoch);
                await this.runSchedule(Schedule.FixedPostUpdate, executionEpoch);
                input?.endFixedStep();
                if (!current()) return;
                fixedSteps++;
                // Over the time budget: stop catching up.
                if (perf && perf.now() - fixedStart >= this.fixedStepBudgetMs_) break;
            }
            // Still behind after the cap or budget: drop the backlog so the accumulator cannot grow unbounded.
            if (this.fixedAccumulator_ >= this.fixedTimestep_) {
                this.fixedAccumulator_ = 0;
            }
            // Fraction into the current fixed step, for render-time interpolation.
            this.resources_.get(Time).fixedAlpha =
                this.fixedTimestep_ > 0 ? this.fixedAccumulator_ / this.fixedTimestep_ : 0;

            await this.runSchedule(Schedule.PreUpdate, executionEpoch);
            await this.runSchedule(Schedule.Update, executionEpoch);
            await this.runSchedule(Schedule.PostUpdate, executionEpoch);
            await this.runSchedule(Schedule.Last, executionEpoch);

            if (this.step_pending_) {
                this.step_pending_ = false;
            }
        }

        if (!current()) return;
        this.frameTiming_ = {
            seq: (this.frameTiming_?.seq ?? 0) + 1, frameMs,
            busyMs: frameClock ? frameClock.now() - frameStart : -1,
            gpuSkips: this.gpuSkips_,
        };
        this.gpuSkips_ = 0;
        for (const observe of this.frameObservers_) {
            try { observe(frameMs); } catch (e) {
                log.error('app', 'Frame observer error', e);
            }
        }
    }

    private finishPlugins_(): void {
        if (this.pluginsFinished_) return;
        this.pluginsFinished_ = true;
        for (const plugin of this.installed_plugins_) {
            try { plugin.finish?.(this); } catch (e) {
                log.error('app', `Plugin "${plugin.name ?? 'unknown'}" finish error`, e);
            }
        }
    }

    private sortPlugins(plugins: Plugin[]): Plugin[] {
        if (plugins.length <= 1) return plugins;

        const nameToIndex = new Map<string, number>();
        for (let i = 0; i < plugins.length; i++) {
            const name = plugins[i].name;
            if (name) {
                if (nameToIndex.has(name)) {
                    log.warn('app', `Duplicate plugin name "${name}" at indices ${nameToIndex.get(name)} and ${i}`);
                }
                nameToIndex.set(name, i);
            }
        }

        const edges = new Map<number, Set<number>>();
        for (let i = 0; i < plugins.length; i++) {
            edges.set(i, new Set());
        }

        for (let i = 0; i < plugins.length; i++) {
            const plugin = plugins[i];
            if (plugin.dependencies) {
                for (const dep of plugin.dependencies) {
                    if (typeof dep !== 'string') continue;
                    const depIndex = nameToIndex.get(dep);
                    if (depIndex !== undefined) {
                        edges.get(i)!.add(depIndex);
                    }
                }
            }
            if (plugin.after) {
                for (const target of plugin.after) {
                    const targetIndex = nameToIndex.get(target);
                    if (targetIndex !== undefined) {
                        edges.get(i)!.add(targetIndex);
                    }
                }
            }
            if (plugin.before) {
                for (const target of plugin.before) {
                    const targetIndex = nameToIndex.get(target);
                    if (targetIndex !== undefined) {
                        edges.get(targetIndex)!.add(i);
                    }
                }
            }
        }

        const sorted: Plugin[] = [];
        const visited = new Set<number>();
        const visiting = new Set<number>();
        const path: number[] = [];

        const visit = (index: number): void => {
            if (visited.has(index)) return;
            if (visiting.has(index)) {
                const cycleStart = path.indexOf(index);
                const cycle = path.slice(cycleStart).concat(index);
                const names = cycle.map(i => plugins[i].name ?? `<index ${i}>`);
                throw new Error(`Circular plugin dependency: ${names.join(' -> ')}`);
            }
            visiting.add(index);
            path.push(index);
            for (const dep of edges.get(index)!) {
                visit(dep);
            }
            path.pop();
            visiting.delete(index);
            visited.add(index);
            sorted.push(plugins[index]);
        };

        for (let i = 0; i < plugins.length; i++) {
            visit(i);
        }
        return sorted;
    }

    /**
     * Expands an ordering name to a system or every member of a set in this schedule. An unknown name resolves to
     * nothing, so ordering against an unregistered system is a no-op.
     */
    private resolverFor(systems: readonly SystemEntry[]): ResolveTargets {
        const nameToIndex = new Map<string, number>();
        for (let i = 0; i < systems.length; i++) {
            nameToIndex.set(systems[i].system._name, i);
        }
        return (name: string): number[] => {
            const direct = nameToIndex.get(name);
            if (direct !== undefined) return [direct];
            const members = this.setMembership_.get(name);
            if (!members) return [];
            const out: number[] = [];
            for (const m of members) {
                const idx = nameToIndex.get(m);
                if (idx !== undefined) out.push(idx);
            }
            return out;
        };
    }

    /**
     * Pairs in `schedule` that touch the same data with nothing deciding which runs first.
     *
     * @beta
     */
    scheduleAmbiguities(schedule: Schedule): Ambiguity[] {
        const systems = this.systems_.get(schedule) ?? [];
        return detectAmbiguities(systems, this.resolverFor(systems));
    }

    /**
     * `schedule` grouped into batches that could run at the same time. See {@link parallelBatches}.
     *
     * @beta
     */
    scheduleBatches(schedule: Schedule): string[][] {
        const systems = this.systems_.get(schedule) ?? [];
        return parallelBatches(systems, this.resolverFor(systems));
    }

    private sortSystems(systems: SystemEntry[]): SystemEntry[] {
        if (systems.length <= 1) {
            return systems;
        }

        const resolveTargets = this.resolverFor(systems);

        // `adj[i]` lists what runs before `i`: the same edges the ambiguity check reads.
        const adj = dependencyEdges(systems, resolveTargets);

        // DFS topological sort with path-aware cycle reporting.
        // color: 0 = unvisited, 1 = in the current DFS stack (GRAY), 2 = done.
        const GRAY = 1, BLACK = 2;
        const color = new Uint8Array(systems.length);
        const stack: number[] = [];
        const sorted: SystemEntry[] = [];

        const visit = (index: number): void => {
            if (color[index] === BLACK) return;
            if (color[index] === GRAY) {
                const cycleStart = stack.indexOf(index);
                const path = stack.slice(cycleStart).map(i => systems[i].system._name);
                path.push(systems[index].system._name);
                throw new Error(`Circular system dependency: ${path.join(' → ')}`);
            }
            color[index] = GRAY;
            stack.push(index);
            for (const dep of adj[index]) visit(dep);
            stack.pop();
            color[index] = BLACK;
            sorted.push(systems[index]);
        };

        for (let i = 0; i < systems.length; i++) visit(i);
        return sorted;
    }

    private startupInFlight_: Promise<void> | null = null;

    private async flushStartupSystems_(): Promise<void> {
        const startup = this.systems_.get(Schedule.Startup)!;
        const executionEpoch = this.executionEpoch_;
        while (startup.length && !this.isExecutionHeld() && !this.frame_paused_ && executionEpoch === this.executionEpoch_) {
            if (!this.startupInFlight_) {
                this.startupInFlight_ = Promise.resolve().then(async () => {
                    await this.runSchedule(Schedule.Startup, executionEpoch);
                    for (let index = startup.length - 1; index >= 0; index--) {
                        if (startup[index].startupInvoked) startup.splice(index, 1);
                    }
                    this.sortedSystemsCache_.delete(Schedule.Startup);
                    this.dependencyCache_.delete(Schedule.Startup);
                }).finally(() => { this.startupInFlight_ = null; });
            }
            await this.startupInFlight_;
        }
    }

    private async runSchedule(schedule: Schedule, executionEpoch = this.executionEpoch_, pausedOnly = false): Promise<void> {
        const rawSystems = this.systems_.get(schedule);
        if (!rawSystems || !this.runner_ || this.frame_paused_ || this.isExecutionHeld() || executionEpoch !== this.executionEpoch_) {
            return;
        }

        let systems = this.sortedSystemsCache_.get(schedule);
        if (!systems) {
            if (rawSystems.some(s => s.runBefore || s.runAfter)) {
                systems = this.sortSystems(rawSystems);
            } else {
                systems = rawSystems;
            }
            this.sortedSystemsCache_.set(schedule, systems);
        }

        const t0 = this.phaseTimings_ ? performance.now() : 0;

        // Systems whose promise has not settled; always empty for synchronous systems.
        const inflight: InflightSystem[] = [];
        const settle = async (): Promise<void> => {
            const waiting = inflight.map((f) => f.done);
            inflight.length = 0;
            await Promise.all(waiting);
        };

        for (let i = 0; i < systems.length; i++) {
            const entry = systems[i];
            if (this.frame_paused_ || this.isExecutionHeld() || executionEpoch !== this.executionEpoch_) break;
            if (schedule === Schedule.Startup && entry.startupInvoked) continue;
            if (pausedOnly && !entry.system._runWhenPaused) continue;
            if (entry.runIf && !entry.runIf()) { if (schedule === Schedule.Startup) entry.startupInvoked = true; continue; }
            if (entry.gate && schedule !== Schedule.Startup && !this.gateOpen_(entry.gate)) continue;

            // A system starts beside an unfinished one only if it neither depends on it nor shares access;
            // undeclared access conflicts with everything.
            if (inflight.length > 0) {
                const dependsOn = this.dependenciesFor(schedule, systems)[i];
                const access = accessOf(entry.system);
                const blocked = inflight.some(
                    (f) => dependsOn.has(f.index) || conflicts(access, f.access),
                );
                if (blocked) await settle();
            }

            if (this.frame_paused_ || this.isExecutionHeld() || executionEpoch !== this.executionEpoch_) break;
            if (schedule === Schedule.Startup) entry.startupInvoked = true;

            try {
                this.currentSystem_ = entry.system._name;
                const result = this.runner_.run(entry.system);
                if (result instanceof Promise) {
                    inflight.push({
                        index: i,
                        access: accessOf(entry.system),
                        done: result.then(
                            () => { this.markSystemStepped(entry); },
                            (e) => { this.reportSystemError(e, entry.system._name); },
                        ),
                    });
                } else {
                    this.markSystemStepped(entry);
                }
            } catch (e) {
                this.reportSystemError(e, entry.system._name);
            } finally {
                // Only for the synchronous stretch: a system parked at an await has no claim on it.
                this.currentSystem_ = '';
            }
        }

        // Nothing parked is nothing to wait for: a schedule of synchronous systems ends without a turn of the task queue.
        if (inflight.length > 0) await settle();

        if (this.phaseTimings_) {
            this.phaseTimings_.set(Schedule[schedule], performance.now() - t0);
        }
    }

    /**
     * What must finish before each system may start, transitively. Ordering edges count even between systems
     * sharing no data: they may be ordered on purpose.
     */
    private dependenciesFor(schedule: Schedule, systems: readonly SystemEntry[]): Set<number>[] {
        let deps = this.dependencyCache_.get(schedule);
        if (!deps) {
            deps = ancestors(dependencyEdges(systems, this.resolverFor(systems)));
            this.dependencyCache_.set(schedule, deps);
        }
        return deps;
    }

    /** Liveness: a system ran, so its owning subsystem stepped this frame. */
    private markSystemStepped(entry: SystemEntry): void {
        if (entry.subsystem) this.subsystems_.markStepped(entry.subsystem);
    }

    /** Reports one system's failure. Pausing stops new starts; systems already in flight are still awaited. */
    private reportSystemError(e: unknown, name: string): void {
        log.error('app', `System "${name}" threw an error`, e);
        if (this.error_handler_) {
            this.error_handler_(e, name);
        }
        if (this.system_error_handler_) {
            const err = e instanceof Error ? e : new Error(String(e));
            if (this.system_error_handler_(err, name) === 'pause') {
                this.frame_paused_ = true;
            }
        }
    }

    private updateTime(delta: number): void {
        const time = this.resources_.get(Time);
        const scale = time.scale >= 0 ? time.scale : 0;
        time.unscaledDelta = delta;
        time.delta = this.isPaused() && !this.step_pending_ ? 0 : delta * scale;
        time.elapsed += time.delta;
        time.frameCount++;
        noteDrawFrame();
        if (this.step_pending_) this.steppedFrames_++;
        time.fixedDelta = this.fixedTimestep_;
    }
}

// =============================================================================
// Web App Factory
// =============================================================================

/**
 * How the host provides the render surface: `gl-context` (an emscripten WebGL2 handle), `webgpu` (a device passed
 * as `preinitializedWebGPUDevice`; the canvas from `canvasSelector`, default '#canvas', must be in the DOM; a
 * native host also injects its surface and omits the selector), or `default` (module.initRenderer()).
 */
export type RenderSurfaceSource =
    | {
        readonly kind: 'gl-context';
        readonly handle: number;
        /** WeChat's EmscriptenGLX context, whose GL calls the library issues natively, not through the JS glue. */
        readonly glx?: boolean;
    }
    | {
        readonly kind: 'webgpu';
        readonly canvasSelector?: string;
        /** Lets `captureFrame` read frames back; fixed when the surface is configured. */
        readonly readback?: boolean;
    }
    | { readonly kind: 'threaded-webgl2' | 'threaded-webgpu' }
    | { readonly kind: 'default' };

export interface WebAppOptions {
    getViewportSize?: () => { width: number; height: number };
    /** See {@link RenderSurfaceSource}; omitted is `{ kind: 'default' }`. */
    renderSurface?: RenderSurfaceSource;
    plugins?: Plugin[];
    /** Set before plugins build so Spine and physics can pull from it. See {@link App.sideModules}. */
    sideModules?: SideModuleHost;
    /** `sideModules` was made for this App alone, so quitting disposes it. See {@link App.setSideModules}. */
    ownsSideModules?: boolean;
    /** Render layers (bits 0..31) sorted by world Y, lower on screen on top. Later: Renderer.setYSortLayers. */
    ySortLayers?: number;
    /**
     * Render layers (bits 0..31) resolved by real depth instead of painter's order, the 2.5D opt-in. Opaque draws
     * write depth front-to-back; blended ones test without writing, back-to-front. A y-sorted layer keeps y-sorting.
     */
    depthLayers?: number;
    /**
     * Render layers (bits 0..31) a camera draws at the screen's resolution after its post-processing, depth-tested against its
     * scene: lettering and signs in a 3D scene stay sharp under a lowered render scale and temporal or fast antialiasing. They go
     * through the scene's exposure and the project's output curve, but not its other effects (colour grade, bloom, fog, vignette). Sprites, text, shapes and meshes take part.
     */
    fullResolutionLayers?: number;
    /**
     * 'linear' decodes sRGB on sample, blends linearly and encodes in the final blit. Fixed at app creation, since
     * shaders compile against it.
     */
    colorSpace?: 'gamma' | 'linear';
    /**
     * Final display curve. Pair `colorSpace: 'linear'` with `'neutral'` to keep detail in bright skies. `neutral`
     * and `aces` capture the frame even with an empty effect stack. See {@link OutputTransform}.
     */
    outputTransform?: OutputTransform;
    /** Scene-target MSAA samples requested; 1 is off, 4 the default. The device may clamp it. */
    msaaSamples?: number;
    /** The compute skin cache (Project Settings > Rendering > Skinning); absent is on, every mesh, 128 MB. */
    skinCache?: SkinCacheConfig;
    /** Allow eligible GPU compute passes to overlap rendering. Defaults to false. */
    asyncCompute?: boolean;
    quality?: QualityConfig;
    /** Seeds the engine's randomness so a run reproduces (replays, pixel assertions). Absent, every run differs. */
    randomSeed?: number;
    /**
     * With a scaleMode ≥ 0, the main camera letterboxes this design resolution regardless of any UI Canvas;
     * omitted or -1 keeps Canvas fit, else raw orthoSize. See {@link ScreenScaling}.
     */
    screenFit?: ScreenScalingData;
}

/** The graphics API a web app's renderer draws through, as a connected device reports it. */
export type GraphicsPath = 'WebGPU' | 'WebGL2' | 'EmscriptenGLX';
export { graphicsPathFor, graphicsPathOf, setAppSurfaceSize, surfaceSizeOf } from './surface';
/** An App over a host-owned engine; factories unwind what they installed if a later step throws. @internal */
export function constructApp(build: (app: App) => void): App {
    const app = App.new();
    const life = app.signal;
    try {
        build(app);
        return app;
    } catch (error) {
        try { if (app.signal === life) app.quit({ keepRenderer: true }); }
        catch (releaseError) { log.warn('app', 'Failed App construction cleanup error', releaseError); }
        throw error;
    }
}

export function createWebApp(module: ESEngineModule, options?: WebAppOptions): App {
    // Restore engine components a prior hot reload's clearUserComponents wiped, so the scene can resolve them.
    seedEngineComponents();
    return constructApp(app => {
        if (options?.sideModules) app.setSideModules(options.sideModules, { owned: options.ownsSideModules });
        const cppRegistry = new module.Registry() as unknown as CppRegistry;
        app.connectCpp(cppRegistry, module, { strict: true, ownedRegistry: true });

        // BEFORE renderer init: shader compilation reads the color-space global.
        applyColorSpace(module, options);
        if (options?.randomSeed !== undefined) module.engine_setRandomSeed?.(options.randomSeed >>> 0);

        const surface: RenderSurfaceSource = options?.renderSurface ?? { kind: 'default' };
        switch (surface.kind) {
            case 'webgpu': {
                const size = options?.getViewportSize?.() ?? { width: 800, height: 600 };
                // Any other format makes the browser copy the whole frame on every present.
                const preferBGRA = (navigator as unknown as {
                    gpu?: { getPreferredCanvasFormat?(): string };
                }).gpu?.getPreferredCanvasFormat?.() === 'bgra8unorm';
                if (!module.initRendererWebGPU(
                    surface.canvasSelector ?? '#canvas', size.width, size.height,
                    surface.readback === true, preferBGRA)) {
                    throw new Error(
                        'WebGPU renderer initialization failed — the module needs a ' +
                        'preinitializedWebGPUDevice and a WebGPU-enabled engine build.');
                }
                watchWebGPUDeviceLoss(module);
                break;
            }
            case 'threaded-webgl2':
            case 'threaded-webgpu':
                if (module.renderThread_bootStatus?.() !== (surface.kind === 'threaded-webgpu' ? 2 : 1)) {
                    throw new Error('Prepare the threaded canvas with await Renderer.prepareThreadedSurface(module) before creating the App.');
                }
                break;
            case 'gl-context':
                if (!module.initRendererWithContext(surface.handle)) {
                    throw new Error(`WebGL2 renderer initialization failed for context ${surface.handle}.`);
                }
                break;
            case 'default':
                if (!module.initRenderer()) {
                    throw new Error('WebGL2 renderer initialization failed for the default canvas.');
                }
                break;
        }
        bindRenderSurface(app, module, surface, options?.getViewportSize);
        applyFrameOptions(module, options);

        app.addPlugin(corePlugin);
        app.setPipeline(new RenderPipeline());
        app.insertResource(UICameraInfo, { ...DEFAULT_UI_CAMERA_INFO });
        app.insertResource(ScreenLayout, { ...ScreenLayout._default });
        app.insertResource(ScreenOverlay, defaultScreenOverlay());
        app.addPlugin(cameraPlugin(options?.getViewportSize));
        app.addPlugin(assetPlugin);
        app.addPlugin(prefabsPlugin);
        app.addPlugin(breakablePlugin);
        app.addPlugin(inputPlugin);
        app.addPlugin(sceneManagerPlugin);
        if (options?.plugins) {
            app.addPlugins(options.plugins);
        }

        applyAppOptions(app, options);
    });
}

/**
 * The module-level twin of {@link App.addPlugin}, for plugin packages: a bundle is imported before an App exists.
 *
 * @experimental
 */
export function addPlugin(plugin: Plugin): void {
    getDefaultContext().pendingPlugins.push(plugin);
}

/**
 * Captures a loaded project's module-level declarations in a plugin, so a host that evaluates the project once
 * can install it on every new App.
 * @experimental
 */
export function captureProjectRegistrations(): Plugin {
    const context = getDefaultContext();
    const plugins = context.drainPendingPlugins() as Plugin[];
    const systems = context.drainPendingSystems();
    return {
        build(app) {
            // Only declarations queued during this synchronous install belong to this game.
            const active = getDefaultContext();
            const firstPlugin = active.pendingPlugins.length;
            const firstSystem = active.pendingSystems.length;
            try {
                for (const plugin of plugins) app.addPlugin(plugin);
                for (let i = firstPlugin; i < active.pendingPlugins.length; i++) {
                    app.addPlugin(active.pendingPlugins[i] as Plugin);
                }
                const all = systems.concat(active.pendingSystems.slice(firstSystem));
                app.addBundleSystems(all as Parameters<App['addBundleSystems']>[0]);
            } finally {
                active.pendingPlugins.splice(firstPlugin);
                active.pendingSystems.splice(firstSystem);
            }
        },
    };
}

/**
 * Installs everything a project bundle registered at module level, plugins first, since a project system may
 * read a resource one inserts.
 *
 * @experimental
 */
export function flushPendingRegistrations(app: App): void {
    const context = getDefaultContext();
    for (const plugin of context.drainPendingPlugins()) app.addPlugin(plugin as Plugin);
    app.addBundleSystems(context.drainPendingSystems() as ReadonlyArray<{ schedule: number; system: SystemDef }>);
}
