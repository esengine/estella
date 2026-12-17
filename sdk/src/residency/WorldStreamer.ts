// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    WorldStreamer.ts
 * @brief   The single authority on which cells of a cooked world exist.
 *
 * Renderers, AI and entities never load or unload places themselves. A cell is an additive scene, so loading and
 * unloading reuse the scene lifecycle with the cell's own asset scope; unloading really destroys, it does not hide.
 */

import {
    desiredResidency, distanceToCell, outsideSourceReach, sourceBounds, withinIndividualReach,
    type ResidencySource, type SourceBounds, type WorldCell, type WorldManifest,
} from './cells';
import { farProxySceneName } from './farProxy';
import { assertWorldManifest } from './manifest';
import type { SceneConfig } from '../scene/sceneManager';
import {
    sameReadiness, type RenderReadiness, type RenderReadinessStamp,
} from '../render/renderReadiness';
import { defineResource } from '../ecs/resource';
import type { World } from '../ecs/world';
import type { App } from '../app/app';
import { log } from '../util/logger';
import { reservePromise } from '../util/reservePromise';

/**
 * `prepared`: fetched, decoded and assets acquired, but with no runtime entity, so nothing in the world can observe it.
 *
 * @experimental
 */
export type CellResidency =
    'unloaded' | 'preparing' | 'prepared' | 'publishing' | 'resident' | 'unloading';

/**
 * The slice of `SceneManager` the streamer drives; tests inject a recording stub.
 *
 * @experimental
 */
export interface WorldStreamHost {
    register(config: SceneConfig): void;
    unregister?(config: SceneConfig): void;
    prepare(name: string): Promise<void>;
    /** Absent reads as not applicable (as on a headless host), never as a successful claim. */
    readyRenderPrograms?(name: string): Promise<RenderReadiness>;
    /** Cancels work in flight when the host supports it. */
    discardPrepared(name: string): number;
    loadAdditive(name: string): Promise<unknown>;
    unload(name: string, options?: { keepPersistent?: boolean; staggered?: boolean }): Promise<void>;
    isLoaded(name: string): boolean;
    /** Finishes now any publication or unload being spread over frames. Absent: nothing is spread. */
    rush?(name: string): void;
    /** A player would see `name` missing, so its spread work may take more of a frame. */
    urge?(name: string, urgent: boolean): void;
}

/**
 * What happens when a source outruns streaming:
 * - `wait` (default): an urgent cell is published at once and the game held until all are in; never a hole.
 * - `publish`: the same, without the hold; a cell still fetching is missing until it arrives.
 * - `budget`: nothing finishes outside the frame budget; urgent cells only get priority.
 *
 * @experimental
 */
export type SlowStreamingPolicy = 'wait' | 'publish' | 'budget';

/** @experimental */
export interface StreamingPolicy {
    /** Concurrent preparations; urgent cells are not held back by it. Default 4. */
    maxLoadingCells: number;
    /** Concurrent publications (spawned over frames). Default 1. */
    maxPublishingCells: number;
    /** Default `wait`. */
    slowStreaming: SlowStreamingPolicy;
    /**
     * A needed cell that is not in is urgent when its distance is within this share of the source's `loadRadius`.
     * Default 0.25.
     */
    slowStreamingRatio: number;
}

/** @experimental */
export const DEFAULT_STREAMING_POLICY: Readonly<StreamingPolicy> = Object.freeze({
    maxLoadingCells: 4,
    maxPublishingCells: 1,
    slowStreaming: 'wait',
    slowStreamingRatio: 0.25,
});

/** @experimental */
export interface WorldStreamerStatus {
    cellCount: number;
    sourceCount: number;
    /** Load radius unioned with the kept band. */
    desiredCells: string[];
    /** Cells any source is close enough to speculate about. */
    prefetchCells: string[];
    residentCells: string[];
    /** Ready and holding nothing the world can see. */
    preparedCells: string[];
    loadingCells: string[];
    unloadingCells: string[];
    /** Cells whose far proxy is drawn in their place. */
    proxyCells: string[];
    /** Since boot; churn is the difference. */
    loadCount: number;
    unloadCount: number;
    /** Preparations begun, and those discarded unpublished. */
    prepareCount: number;
    cancelCount: number;
    /** Preparations begun before anything asked for the cell. */
    prefetchRequests: number;
    /** Acquisitions released by discarding readiness, not by unloading. */
    cancelledRefs: number;
    /**
     * Decided when a cell is first demanded: existing readiness is a hit; nothing, or a preparation still in flight,
     * is a miss, since the player waited either way.
     */
    prefetchHits: number;
    prefetchMisses: number;
    /** Milliseconds from demand to resident. */
    lastDemandToResidentMs: number;
    /** See {@link StreamingPolicy.slowStreamingRatio}. */
    urgentCells: string[];
    /** Wanted cells waiting on `maxLoadingCells` or `maxPublishingCells`. */
    queuedCells: string[];
    /** Held for an urgent cell (policy `wait`). */
    holding: boolean;
    /** Hold count and total milliseconds held. */
    holdCount: number;
    holdMs: number;
    /** Urgent publications or unloads finished outside the budget. */
    rushCount: number;
    policy: StreamingPolicy;
}

interface CellState {
    readonly registeredName: string;
    cell: WorldCell;
    proxy: ProxyState | undefined;
    residency: CellResidency;
    /**
     * Owed before the cell counts as prepared. Only read here: which programs a cell needs is the renderer's
     * answer, not the streamer's.
     */
    assetsReady: boolean;
    /** Null while still owed. */
    renderReadiness: RenderReadinessStamp | null;
    /** Keeps retries from stacking. */
    readinessInFlight: boolean;
    discarding: boolean;
    /** Times publication found the claim stale; zero after a quiet dwell is the point of preparing early. */
    restamps: number;
    /** The last reconciliation's ask; async completions re-read it. */
    desired: boolean;
    speculated: boolean;
    /** Where the last load spent its time, per phase. */
    phases: Record<string, number>;
    issuedAt: number;
    /** Issue to resident, wall time; mostly not engine work. */
    delivery: number;
    demandedAt: number;
    preparedAt: number;
    /** Publication start, so the wait before it is not charged to it. */
    publishedAt: number;
    /** Issue to prepared: what a hit saves. */
    prepareMs: number;
    /** Publish to resident: what a hit still costs. */
    publishMs: number;
    /** All a player waits through. */
    demandToResidentMs: number;
    /** Prepared to demanded; only hits have one. */
    dwellMs: number;
    outcome: 'hit' | 'miss' | '';
    /** A source is upon it while it is not in. */
    urgent: boolean;
    /** The last preparation or publication failed; such a cell never holds the game, or it would hold forever. */
    failed: boolean;
}

/** A scene of the cell's merged static meshes, in the world while the cell is not. */
interface ProxyState {
    scene: string;
    residency: 'unloaded' | 'loading' | 'prepared' | 'resident' | 'unloading';
    wanted: boolean;
    /** A failed proxy releases the near cell. Infinity means its one retry also failed. */
    retryAfter: number | undefined;
}

const PROXY_RETRY_DELAY_MS = 1000;

function newCellState(cell: WorldCell, registeredName: string, proxyScene?: string): CellState {
    return {
        registeredName, cell, proxy: proxyScene === undefined ? undefined : {
            scene: proxyScene, residency: 'unloaded', wanted: false, retryAfter: undefined,
        },
        residency: 'unloaded', desired: false, speculated: false,
        assetsReady: false, renderReadiness: null, readinessInFlight: false, discarding: false,
        restamps: 0, phases: {}, issuedAt: 0, delivery: 0,
        demandedAt: 0, preparedAt: 0, publishedAt: 0,
        prepareMs: 0, publishMs: 0, demandToResidentMs: 0, dwellMs: 0, outcome: '',
        urgent: false, failed: false,
    };
}

/** @experimental */
export interface CellDelivery {
    /** Preparation phases, which run between frames on no system timer. */
    phases: Record<string, number>;
    /** Issue to resident; for a hit it includes the dwell, so it is not a latency. */
    deliveryMs: number;
    prepareMs: number;
    publishMs: number;
    /** The latency a player feels. */
    demandToResidentMs: number;
    /** How long readiness waited to be wanted; zero on a miss. */
    dwellMs: number;
    outcome: 'hit' | 'miss' | '';
}

export class WorldStreamer {
    /** Installed by a runtime that registers several maps in one scene manager. @internal */
    sourceSceneAllowed?: (scene: string) => boolean;
    private readonly host_: WorldStreamHost;
    private readonly world_?: World;
    private population_?: symbol;
    private manifest_: WorldManifest | null = null;
    private readonly registrations_: SceneConfig[] = [];
    /** In manifest order, so every list this produces is stable. */
    private readonly cells_ = new Map<string, CellState>();
    private readonly restoring_ = new Set<string>();
    private readonly occupiedSlots_ = { preparing: 0, publishing: 0 };
    private hasProxies_ = false;
    private sourceCount_ = 0;
    private loadCount_ = 0;
    private unloadCount_ = 0;
    private prepareCount_ = 0;
    private cancelCount_ = 0;
    private cancelledRefs_ = 0;
    private prefetchRequests_ = 0;
    private prefetchHits_ = 0;
    private prefetchMisses_ = 0;
    private lastDemandToResident_ = 0;
    private readonly operations_ = new Set<Promise<void>>();
    private wakeDrain_?: () => void;
    private clearPromise_: Promise<void> | null = null;
    private clearing_ = false;
    private manifestRequest_ = 0;
    private policy_: StreamingPolicy = { ...DEFAULT_STREAMING_POLICY };
    /** The latest reconciliation's work order; its identity also detects re-entry from host callbacks. */
    private order_: string[] = [];
    private holding_ = false;
    private holdStarted_ = 0;
    private holdCount_ = 0;
    private holdMs_ = 0;
    private rushCount_ = 0;
    private onHold_: ((held: boolean) => void) | null = null;
    private appPaused_: () => boolean = () => false;
    private residencyEpoch_ = 0;

    constructor(host: WorldStreamHost, world?: World) {
        this.host_ = host;
        this.world_ = world;
        this.population_ = world?.entityLifetime;
    }

    /** Adopts (or detaches) a world once the previous one's operations drain. The latest request wins. */
    async loadManifest(
        manifest: WorldManifest | null, sceneConfig?: (cell: WorldCell) => SceneConfig,
        proxyConfig?: (cell: WorldCell, scene: string, path: string) => SceneConfig,
    ): Promise<void> {
        if (manifest !== null) assertWorldManifest(manifest);
        const request = ++this.manifestRequest_;
        if (this.cells_.size > 0 || this.clearing_) await this.clearCells_();
        if (request !== this.manifestRequest_) return;
        for (const config of this.registrations_) this.host_.unregister?.(config);
        this.registrations_.length = 0;
        this.manifest_ = manifest;
        this.sourceCount_ = 0;
        this.residencyEpoch_++;
        this.cells_.clear();
        this.restoring_.clear();
        this.hasProxies_ = false;
        if (!manifest) return;
        const register = (config: SceneConfig): void => {
            this.host_.register(config);
            this.registrations_.push(config);
        };
        for (const cell of manifest.cells) {
            register(sceneConfig?.(cell) ?? { name: cell.name, path: cell.path });
            let proxyScene: string | undefined;
            if (cell.proxy && manifest.farDistance !== undefined) {
                proxyScene = farProxySceneName(cell.name);
                register(proxyConfig?.(cell, proxyScene, cell.proxy) ?? { name: proxyScene, path: cell.proxy });
                this.hasProxies_ = true;
            }
            this.cells_.set(cell.name, newCellState(cell, cell.name, proxyScene));
        }
    }

    private refreshPopulation_(): void {
        const population = this.world_?.entityLifetime;
        if (population === this.population_) return;
        this.population_ = population;
        this.operations_.clear();
        this.order_ = [];
        this.occupiedSlots_.preparing = this.occupiedSlots_.publishing = 0;
        for (const [name, state] of this.cells_) {
            // The keep band survives a world reset, but live objects and preparations are rebuilt.
            if (state.residency === 'resident' || state.residency === 'publishing') this.restoring_.add(name);
            this.cells_.set(name, newCellState(state.cell, name, state.proxy?.scene));
        }
        this.residencyEpoch_++;
        this.wakeDrain_?.();
        this.setHolding_(false);
    }

    get manifest(): WorldManifest | null {
        return this.manifest_;
    }

    get policy(): Readonly<StreamingPolicy> {
        return this.policy_;
    }

    /** Omitted fields keep their value; caps below one become one. */
    setPolicy(policy: Partial<StreamingPolicy>): void {
        const next = { ...this.policy_, ...policy };
        next.maxLoadingCells = Math.max(1, Math.floor(next.maxLoadingCells));
        next.maxPublishingCells = Math.max(1, Math.floor(next.maxPublishingCells));
        next.slowStreamingRatio = Math.max(0, next.slowStreamingRatio);
        if (next.slowStreaming !== 'wait' && next.slowStreaming !== 'publish' && next.slowStreaming !== 'budget') {
            next.slowStreaming = DEFAULT_STREAMING_POLICY.slowStreaming;
        }
        this.policy_ = next;
        if (next.slowStreaming !== 'wait') this.setHolding_(false);
    }

    /**
     * `onHold` gets true when an urgent-cell hold (policy `wait`) begins and false when it ends. `paused` lets the
     * residency system tell its own hold from the game's pause.
     */
    setHoldHandler(onHold: ((held: boolean) => void) | null, paused: () => boolean = () => false): void {
        this.onHold_ = onHold;
        this.appPaused_ = paused;
    }

    get holding(): boolean {
        return this.holding_;
    }

    /** Paused by someone other than this streamer; residency then waits too. */
    pausedWithoutHold(): boolean {
        return !this.holding_ && this.appPaused_();
    }

    private setHolding_(held: boolean): void {
        if (held === this.holding_) return;
        this.holding_ = held;
        const now = performance.now();
        if (held) { this.holdCount_++; this.holdStarted_ = now; }
        else this.holdMs_ += now - this.holdStarted_;
        this.onHold_?.(held);
    }

    /** Bumped whenever a cell enters or leaves residency or a world is adopted. */
    get residencyEpoch(): number {
        return this.residencyEpoch_;
    }

    residencyOf(name: string): CellResidency {
        return this.cells_.get(name)?.residency ?? 'unloaded';
    }

    /**
     * Null when the cell holds no claim, including on a host with no renderer (not applicable, which must stay
     * distinct from a successful claim). Publication reads this to re-check freshness.
     *
     * @experimental
     */
    renderReadinessOf(name: string): RenderReadinessStamp | null {
        return this.cells_.get(name)?.renderReadiness ?? null;
    }

    /**
     * Times publication found the claim stale and renewed it. Expected zero across a quiet dwell; readying twice is
     * what prefetching exists to avoid.
     *
     * @experimental
     */
    restampsOf(name: string): number {
        return this.cells_.get(name)?.restamps ?? 0;
    }

    /** Most of a load runs between frames, where no frame profiler can attribute it. */
    recordPhase(name: string, phase: string, ms: number): void {
        const state = this.cells_.get(name);
        if (state) state.phases[phase] = (state.phases[phase] ?? 0) + ms;
    }

    /** Per cell rather than averaged: a mean over hits and misses describes no real arrival. */
    delivery(): Record<string, CellDelivery> {
        const out: Record<string, CellDelivery> = {};
        if (this.population_ !== this.world_?.entityLifetime) return out;
        for (const [name, state] of this.cells_) {
            if (state.delivery === 0 && Object.keys(state.phases).length === 0) continue;
            out[name] = {
                phases: { ...state.phases },
                deliveryMs: state.delivery,
                prepareMs: state.prepareMs,
                publishMs: state.publishMs,
                demandToResidentMs: state.demandToResidentMs,
                dwellMs: state.dwellMs,
                outcome: state.outcome,
            };
        }
        return out;
    }

    /** Sources are unioned, never folded, so a second camera cannot unload the world the first stands in. */
    update(sources: readonly ResidencySource[]): void {
        if (!this.manifest_) return;
        this.refreshPopulation_();
        if (this.clearing_) return;
        this.sourceCount_ = sources.length;
        if (this.cells_.size === 0) return;
        const bounds = sourceBounds(sources);
        const { candidates, proxies } = this.hasProxies_ ? this.relevantCellsWithProxies_(sources, bounds)
            : { candidates: this.relevantCells_(bounds), proxies: [] };
        const cells: WorldCell[] = [];
        const resident = new Set<string>();
        for (const state of candidates) {
            cells.push(state.cell);
            // Publishing counts as resident so the load is not asked twice; unloading does not, so a returning
            // source re-issues the load.
            if (state.residency === 'resident' || state.residency === 'publishing') resident.add(state.registeredName);
        }
        const decision = desiredResidency(cells, sources, resident, this.restoring_);

        const target = new Set(decision.target);
        const speculated = new Set(decision.prefetch);
        const now = performance.now();
        for (const state of candidates) {
            const name = state.registeredName;
            const wanted = target.has(name);
            if (!wanted || state.residency === 'resident') this.restoring_.delete(name);
            if (wanted && !state.desired) this.demand_(state, now);
            state.desired = wanted;
            state.speculated = speculated.has(name);
        }
        const order = [...decision.toLoad, ...decision.prefetch.filter((name) => !target.has(name))];
        this.order_ = order;
        this.judgeUrgency_(sources, candidates, order);
        if (this.order_ !== order) return;
        // Settle proxy wants before stepping cells: a leaving cell reads its proxy's want to decide whether it may go.
        for (const { state, proxy, inRange } of proxies) {
            proxy.wanted = !this.clearing_ && inRange && !(state.residency === 'resident' && state.desired);
            if (!proxy.wanted) proxy.retryAfter = undefined;
        }
        // Demanded and nearest first, then speculation, then what nobody needs.
        for (const name of order) {
            this.step_(name);
            if (this.order_ !== order) return;
        }
        for (const { state } of proxies) {
            this.stepProxy_(state, now);
            if (this.order_ !== order) return;
        }
        for (const name of decision.toUnload) {
            this.step_(name);
            if (this.order_ !== order) return;
        }
        for (const state of candidates) {
            if ((state.residency === 'prepared' || state.residency === 'preparing') && !state.desired && !state.speculated) {
                this.step_(state.registeredName);
                if (this.order_ !== order) return;
            }
        }
        this.judgeHold_(candidates);
    }

    private relevantCells_(bounds: SourceBounds): CellState[] {
        const candidates: CellState[] = [];
        const individual = bounds.individual;
        for (const state of this.cells_.values()) {
            // A renamed box can address another registration in the exact decision.
            if (state.registeredName !== state.cell.name) return [...this.cells_.values()];
            if (state.residency !== 'unloaded' || state.desired || state.speculated || state.urgent ||
                (this.restoring_.size > 0 && this.restoring_.has(state.registeredName)) ||
                (!outsideSourceReach(state.cell, bounds, bounds.reach) &&
                 (!individual || withinIndividualReach(state.cell, individual)))) candidates.push(state);
        }
        return candidates;
    }

    private relevantCellsWithProxies_(sources: readonly ResidencySource[], bounds: SourceBounds) {
        const candidates: CellState[] = [];
        const proxies: Array<{ state: CellState; proxy: ProxyState; inRange: boolean }> = [];
        const individual = bounds.individual;
        const far = this.manifest_?.farDistance ?? 0;
        const combinedReach = Math.max(bounds.reach, far);
        const rejectNearFromFarBounds = individual !== undefined && far > 0 && far >= bounds.reach;
        let renamed = false;
        for (const state of this.cells_.values()) {
            // Registrations keep their keys if a caller edits the manifest in place; a renamed box can then address
            // a different registration in the exact decision.
            const { cell, proxy } = state;
            renamed ||= state.registeredName !== cell.name;
            const active = state.residency !== 'unloaded' || state.desired || state.speculated || state.urgent ||
                (this.restoring_.size > 0 && this.restoring_.has(state.registeredName));
            if (active) candidates.push(state);
            if (active && !proxy) continue;
            const reach = proxy ? combinedReach : bounds.reach;
            let inRange = false;
            if (!outsideSourceReach(cell, bounds, reach)) {
                const inFarBounds = proxy !== undefined && far > 0 && (reach === far || !outsideSourceReach(cell, bounds, far)) &&
                    (!individual || withinIndividualReach(cell, individual, far));
                // When far bounds cover near reach, a gap between sources can reject both paths.
                if (!active && (!rejectNearFromFarBounds || !proxy || inFarBounds) &&
                    (reach === bounds.reach || !outsideSourceReach(cell, bounds, bounds.reach)) &&
                    (!individual || withinIndividualReach(cell, individual))) candidates.push(state);
                inRange = inFarBounds && sources.some(source => distanceToCell(cell, source.x, source.z) <= far);
            }
            if (proxy && (inRange || proxy.wanted || proxy.retryAfter !== undefined || proxy.residency !== 'unloaded')) proxies.push({ state, proxy, inRange });
        }
        return { candidates: renamed ? [...this.cells_.values()] : candidates, proxies };
    }

    /**
     * Marks desired, non-resident cells within `slowStreamingRatio` of a source's load radius as urgent. Under `wait`
     * and `publish`, rushes any publication or departure keeping them from being resident.
     */
    private judgeUrgency_(sources: readonly ResidencySource[], candidates: readonly CellState[], order: readonly string[]): void {
        const ratio = this.policy_.slowStreamingRatio;
        for (const state of candidates) {
            const name = state.registeredName;
            let urgent = false;
            if (state.desired && state.residency !== 'resident') {
                for (const source of sources) {
                    if (distanceToCell(state.cell, source.x, source.z) <= ratio * source.loadRadius) { urgent = true; break; }
                }
            }
            if (urgent !== state.urgent) {
                state.urgent = urgent;
                this.host_.urge?.(name, urgent);
                if (this.order_ !== order) return;
            }
            if (urgent && (state.residency === 'publishing' || state.residency === 'unloading') && this.policy_.slowStreaming !== 'budget') {
                this.rush_(name);
                if (this.order_ !== order) return;
            }
        }
    }

    private rush_(name: string): void {
        if (!this.host_.rush) return;
        this.rushCount_++;
        this.host_.rush(name);
    }

    /** Under `wait`, the game is held while any urgent cell that can still arrive is not in. */
    private judgeHold_(candidates?: readonly CellState[]): void {
        let held = false;
        if (this.policy_.slowStreaming === 'wait' && !this.clearing_) {
            for (const state of candidates ?? this.cells_.values()) {
                if (state.urgent && !state.failed && state.residency !== 'resident') { held = true; break; }
            }
        }
        this.setHolding_(held);
    }

    /** A slot came free: step waiting cells again in the last reconciliation's order. */
    private pump_(): void {
        if (this.clearing_) return;
        // Skip failed cells; the next reconciliation retries them, rather than retrying at once forever.
        const order = this.order_;
        for (const name of order) {
            if (!this.cells_.get(name)?.failed) this.step_(name);
            if (this.order_ !== order) return;
        }
        this.judgeHold_();
    }

    private setResidency_(state: CellState, next: CellResidency): void {
        const previous = state.residency;
        if (previous === 'preparing' || previous === 'publishing') this.occupiedSlots_[previous]--;
        state.residency = next;
        if (next === 'preparing' || next === 'publishing') this.occupiedSlots_[next]++;
    }


    private stepProxy_(state: CellState, now?: number): void {
        const proxy = state.proxy;
        if (!proxy || proxy.residency === 'loading' || proxy.residency === 'unloading') return;
        if (proxy.wanted && (proxy.residency === 'unloaded' || proxy.residency === 'prepared')) {
            if (proxy.retryAfter !== undefined && (now ?? performance.now()) < proxy.retryAfter) return;
            const prepare = proxy.residency === 'unloaded';
            const population = this.population_;
            proxy.residency = 'loading';
            this.run_(async (): Promise<'prepared' | 'resident'> => {
                if (prepare) await this.host_.prepare(proxy.scene);
                if (!proxy.wanted || population !== this.world_?.entityLifetime) return 'prepared';
                const ready = this.host_.readyRenderPrograms;
                if (ready) {
                    const outcome = await this.askReadiness_(proxy.scene, ready);
                    // An owed stamp leaves the proxy prepared; a later reconciliation retries without refetching.
                    if (outcome.applicable && !outcome.stamp) return 'prepared';
                }
                if (!proxy.wanted || population !== this.world_?.entityLifetime) return 'prepared';
                await this.host_.loadAdditive(proxy.scene);
                return 'resident';
            },
                outcome => {
                    proxy.residency = outcome;
                    if (outcome === 'resident') proxy.retryAfter = undefined;
                    if (!proxy.wanted) this.stepProxy_(state);
                    else if (outcome === 'resident') this.releaseWaitingCell_(state);
                },
                (err) => {
                    if (proxy.wanted) {
                        proxy.retryAfter = proxy.retryAfter === undefined ? performance.now() + PROXY_RETRY_DELAY_MS : Infinity;
                    }
                    log.error('residency', `far proxy "${proxy.scene}" did not load`, err);
                    this.discardProxy_(proxy);
                    if (proxy.retryAfter !== undefined) this.releaseWaitingCell_(state);
                });
        } else if (!proxy.wanted && proxy.residency === 'prepared') {
            this.discardProxy_(proxy);
        } else if (!proxy.wanted && proxy.residency === 'resident') {
            proxy.residency = 'unloading';
            this.run_(() => this.host_.unload(proxy.scene, { keepPersistent: false }),
                () => { proxy.residency = 'unloaded'; this.stepProxy_(state); },
                (err) => {
                    proxy.residency = this.host_.isLoaded(proxy.scene) ? 'resident' : 'unloaded';
                    log.error('residency', `far proxy "${proxy.scene}" did not unload`, err);
                });
        }
    }

    /** Continues a departure that was waiting for its proxy to publish or fail. */
    private releaseWaitingCell_(state: CellState): void {
        if (state.residency === 'resident' && !state.desired && this.cells_.get(state.registeredName) === state) {
            this.step_(state.registeredName);
        }
    }

    private discardProxy_(proxy: ProxyState): void {
        proxy.residency = 'loading';
        try {
            this.cancelledRefs_ += this.host_.discardPrepared(proxy.scene);
        } finally {
            proxy.residency = 'unloaded';
        }
    }

    /** Drains every cell and preparation and cancels pending adoption; registrations stay reusable. */
    clear(): Promise<void> {
        this.manifestRequest_++;
        return this.clearCells_();
    }

    private clearCells_(): Promise<void> {
        if (this.clearPromise_) return this.clearPromise_;
        this.clearing_ = true;
        this.order_ = [];
        this.sourceCount_ = 0;
        let resolveDrain!: (drain: Promise<void>) => void;
        const pending = new Promise<void>(resolve => { resolveDrain = resolve; });
        const clear = pending.finally(() => {
            this.clearing_ = false;
            this.clearPromise_ = null;
        });
        // Install the shared drain before any synchronous host notification.
        this.clearPromise_ = clear;
        resolveDrain(this.drainCells_());
        return clear;
    }

    private async drainCells_(): Promise<void> {
        this.refreshPopulation_();
        this.restoring_.clear();
        this.setHolding_(false);
        for (const [name, state] of this.cells_) {
            state.desired = false;
            state.speculated = false;
            // Finish spread-out work and frame-gated preparations now: a world being cleared may get no more frames.
            if (state.residency === 'publishing' || state.residency === 'unloading' || state.residency === 'preparing') {
                this.host_.rush?.(name);
            }
        }
        for (const state of this.cells_.values()) {
            const { proxy } = state;
            if (!proxy) continue;
            proxy.wanted = false;
            proxy.retryAfter = undefined;
            if (proxy.residency === 'loading') this.host_.rush?.(proxy.scene);
            this.stepProxy_(state);
        }
        for (const name of this.cells_.keys()) this.step_(name);
        await this.waitForDrain_();
        this.restoring_.clear();
        const remaining = [...this.cells_].filter(([, state]) => state.residency !== 'unloaded').map(([name]) => name);
        for (const { proxy } of this.cells_.values()) if (proxy && proxy.residency !== 'unloaded') remaining.push(proxy.scene);
        if (remaining.length > 0) throw new Error(`World residency could not release: ${remaining.join(', ')}`);
    }

    private async waitForDrain_(): Promise<void> {
        const off = this.world_?.onCoreDisconnect(() => this.wakeDrain_?.());
        try {
            // A synchronous host callback can start a drain before its own operation is registered.
            await Promise.resolve();
            this.refreshPopulation_();
            // Publication can start an unload; follow the chain while it belongs to this population.
            while (this.operations_.size > 0) {
                const reset = this.world_ ? reservePromise<void>() : undefined;
                this.wakeDrain_ = reset?.resolve;
                const pending = Promise.allSettled([...this.operations_]);
                await (reset ? Promise.race([pending, reset.promise]) : pending);
                this.refreshPopulation_();
            }
        } finally {
            off?.();
            this.wakeDrain_ = undefined;
        }
    }

    /** Tracks host operations through their handlers so a replacement world cannot reuse a live scene name. */
    private run_<T>(action: () => Promise<T>, done: (value: T) => void, failed: (error: unknown) => void): void {
        const population = this.population_;
        if (population !== this.world_?.entityLifetime) return;
        let result: Promise<T>;
        try { result = Promise.resolve(action()); } catch (error) { result = Promise.reject(error); }
        const operation = result.then(
            value => { if (population === this.world_?.entityLifetime) done(value); },
            error => { if (population === this.world_?.entityLifetime) failed(error); },
        );
        if (population === this.population_) this.operations_.add(operation);
        void operation.then(
            () => { this.operations_.delete(operation); },
            error => {
                this.operations_.delete(operation);
                log.error('residency', 'cell completion failed', error);
            },
        );
    }

    status(): WorldStreamerStatus {
        // A report can arrive between a core reset and the next reconcile; only update may consume the old states.
        const currentPopulation = this.population_ === this.world_?.entityLifetime;
        const desiredCells: string[] = [];
        const prefetchCells: string[] = [];
        const residentCells: string[] = [];
        const preparedCells: string[] = [];
        const loadingCells: string[] = [];
        const unloadingCells: string[] = [];
        const proxyCells: string[] = [];
        const urgentCells: string[] = [];
        const queuedCells: string[] = [];
        for (const [name, state] of currentPopulation ? this.cells_ : []) {
            if (state.proxy?.residency === 'resident') proxyCells.push(name);
            if (state.desired) desiredCells.push(name);
            if (state.speculated) prefetchCells.push(name);
            if (state.urgent) urgentCells.push(name);
            if ((state.residency === 'unloaded' && (state.desired || state.speculated))
                || (state.residency === 'prepared' && state.desired)) queuedCells.push(name);
            if (state.residency === 'resident') residentCells.push(name);
            else if (state.residency === 'prepared') preparedCells.push(name);
            else if (state.residency === 'preparing' || state.residency === 'publishing') {
                loadingCells.push(name);
            } else if (state.residency === 'unloading') unloadingCells.push(name);
        }
        return {
            cellCount: this.cells_.size,
            sourceCount: currentPopulation ? this.sourceCount_ : 0,
            desiredCells, prefetchCells, residentCells, preparedCells,
            loadingCells, unloadingCells,
            proxyCells,
            loadCount: this.loadCount_, unloadCount: this.unloadCount_,
            prepareCount: this.prepareCount_, cancelCount: this.cancelCount_,
            prefetchRequests: this.prefetchRequests_,
            cancelledRefs: this.cancelledRefs_,
            prefetchHits: this.prefetchHits_, prefetchMisses: this.prefetchMisses_,
            lastDemandToResidentMs: this.lastDemandToResident_,
            urgentCells, queuedCells,
            holding: currentPopulation && this.holding_,
            holdCount: this.holdCount_,
            holdMs: this.holdMs_ + (this.holding_ ? performance.now() - this.holdStarted_ : 0),
            rushCount: this.rushCount_,
            policy: { ...this.policy_ },
        };
    }

    /**
     * Judges hit or miss at demand time, not publication: every cell is prepared by the time it publishes, but only
     * readiness that existed when asked shortened the wait.
     */
    private demand_(state: CellState, now: number): void {
        state.demandedAt = now;
        // Already resident or publishing: no publication owed, so nothing to judge.
        if (state.residency === 'resident' || state.residency === 'publishing') return;
        if (state.residency === 'prepared') {
            this.prefetchHits_++;
            state.outcome = 'hit';
            state.dwellMs = now - state.preparedAt;
        } else {
            this.prefetchMisses_++;
            state.outcome = 'miss';
            state.dwellMs = 0;
        }
    }

    /**
     * Moves one cell toward its target, or waits while an earlier move is in flight. Re-entered when that move
     * finishes, so a source that turned around re-issues the opposite move; otherwise an overtaken load stays forever.
     */
    private step_(name: string): void {
        const state = this.cells_.get(name);
        if (!state) return;
        if (state.readinessInFlight || state.discarding) return;
        if (state.residency === 'preparing') {
            // Only the program claim is left. Retry it here: a refused claim (a device rebuilt mid-readying) costs
            // one more attempt, not the whole preparation.
            if (!state.desired && !state.speculated) {
                if (state.assetsReady) this.discardPrepared_(name, state);
                else this.cancelPreparing_(name, state);
            } else if (state.assetsReady) this.settleReadiness_(name, state);
            return;
        }
        if (state.residency === 'publishing' || state.residency === 'unloading') return;
        if (state.residency === 'unloaded' && (state.desired || state.speculated)) {
            // Past the cap it waits for `pump_`. Urgent cells skip the cap: queued behind prefetches, the cell under a
            // player was missing for seconds.
            if (!state.urgent && this.occupiedSlots_.preparing >= this.policy_.maxLoadingCells) return;
            this.beginPrepare_(name, state);
        } else if (state.residency === 'prepared' && state.desired) {
            // Urgent cells skip the publishing cap too.
            if (!state.urgent && this.occupiedSlots_.publishing >= this.policy_.maxPublishingCells) return;
            this.publishWhenReady_(name, state);
        } else if (state.residency === 'prepared' && !state.speculated) {
            // Speculation is not authority: a cell nobody is near is discarded, not published because it is ready.
            this.discardPrepared_(name, state);
        } else if (state.residency === 'resident' && !state.desired) {
            // Wait for the far proxy, so the place does not vanish while it arrives.
            const proxy = state.proxy;
            if (proxy && proxy.wanted && proxy.retryAfter === undefined && proxy.residency !== 'resident' && !this.clearing_) return;
            this.beginUnload_(name, state);
        }
    }

    private discardPrepared_(name: string, state: CellState): void {
        // A nested update may request this cell while the host releases receipts; block publication until done.
        state.discarding = true;
        try {
            this.cancelledRefs_ += this.host_.discardPrepared(name);
        } finally { state.discarding = false; }
        this.finishDiscard_(state);
    }

    private cancelPreparing_(name: string, state: CellState): void {
        // Hold the slot until the old attempt settles; a host finishing despite cancellation may leave receipts.
        state.discarding = true;
        try { this.cancelledRefs_ += this.host_.discardPrepared(name); }
        catch (err) {
            state.discarding = false;
            log.error('residency', `cell "${name}" could not cancel preparation`, err);
        }
    }

    private finishDiscard_(state: CellState): void {
        const wasPreparing = state.residency === 'preparing';
        state.discarding = false;
        this.setResidency_(state, 'unloaded');
        state.assetsReady = false;
        state.renderReadiness = null;
        this.cancelCount_++;
        if (wasPreparing && this.clearing_) {
            state.urgent = false;
            this.host_.urge?.(state.registeredName, false);
        }
        if (wasPreparing || state.desired || state.speculated) this.pump_();
    }

    private beginPrepare_(name: string, state: CellState): void {
        this.setResidency_(state, 'preparing');
        state.phases = {};
        state.issuedAt = performance.now();
        state.prepareMs = 0;
        state.publishMs = 0;
        state.demandToResidentMs = 0;
        this.prepareCount_++;
        if (!state.desired) {
            // A fresh speculation: the last verdict belonged to the last delivery.
            this.prefetchRequests_++;
            state.outcome = '';
            state.dwellMs = 0;
        }
        state.assetsReady = false;
        state.renderReadiness = null;
        this.run_(() => this.host_.prepare(name),
            () => {
                if (state.discarding) {
                    state.failed = false;
                    this.discardPrepared_(name, state);
                    return;
                }
                // One of two obligations; `prepared` also needs the render claim.
                state.assetsReady = true;
                this.step_(name);
            },
            (err) => {
                if (state.discarding) {
                    state.failed = false;
                    this.finishDiscard_(state);
                    return;
                }
                this.setResidency_(state, 'unloaded');
                state.assetsReady = false;
                state.failed = true;
                log.error('residency', `cell "${name}" did not prepare`, err);
                this.pump_();
            },
        );
    }

    /**
     * A failed claim leaves the cell `preparing` with assets intact for the next step to retry, rather than
     * discarding an almost finished preparation.
     */
    private settleReadiness_(name: string, state: CellState): void {
        const ready = this.host_.readyRenderPrograms;
        if (!ready) { this.markPrepared_(name, state); return; }

        state.readinessInFlight = true;
        this.run_(() => this.askReadiness_(name, ready),
            (outcome) => {
                state.readinessInFlight = false;
                if (!state.desired && !state.speculated) { this.discardPrepared_(name, state); return; }
                // A host with no renderer owes nothing.
                if (!outcome.applicable) { this.markPrepared_(name, state); return; }
                if (!outcome.stamp) {
                    log.warn('residency',
                             `cell "${name}" readied no render programs; still owed`);
                    return;
                }
                state.renderReadiness = outcome.stamp;
                this.markPrepared_(name, state);
            },
            (err) => {
                state.readinessInFlight = false;
                log.error('residency', `cell "${name}" could not ready its programs`, err);
                if (!state.desired && !state.speculated) this.step_(name);
            },
        );
    }

    /** Always a promise: a synchronous throw would otherwise unwind through the step and leave it half done. */
    private askReadiness_(
        name: string, ready: NonNullable<WorldStreamHost['readyRenderPrograms']>,
    ): Promise<RenderReadiness> {
        // Time the call, not the settle: the work is synchronous, and the settle also counts whatever ran after
        // (6 ms of compile read as 52).
        const began = performance.now();
        try {
            return Promise.resolve(ready.call(this.host_, name));
        } catch (err) {
            return Promise.reject(err);
        } finally {
            this.recordPhase(name, 'readying', performance.now() - began);
        }
    }

    private markPrepared_(name: string, state: CellState): void {
        this.setResidency_(state, 'prepared');
        state.preparedAt = performance.now();
        state.prepareMs = state.preparedAt - state.issuedAt;
        // The world may have moved since this began; re-ask whether the cell is wanted.
        this.step_(name);
        this.pump_();
    }

    /**
     * Re-derives the render claim before publishing, since the prepared one describes then. A stale claim blocks
     * publication without sending the cell back; an unpayable one leaves it prepared.
     */
    private publishWhenReady_(name: string, state: CellState): void {
        const ready = this.host_.readyRenderPrograms;
        // No claim to refresh: none applied at preparation.
        if (!ready || !state.renderReadiness) { this.beginLoad_(name, state); return; }
        if (state.readinessInFlight) return;

        state.readinessInFlight = true;
        this.run_(() => this.askReadiness_(name, ready),
            (outcome) => {
                state.readinessInFlight = false;
                if (!state.desired) { this.step_(name); return; }
                if (!outcome.applicable) { this.beginLoad_(name, state); return; }
                if (!outcome.stamp) {
                    // Readying refused, most likely by a device that changed underneath it.
                    log.warn('residency',
                             `cell "${name}" cannot publish: its programs are not ready`);
                    return;
                }
                // Compare rather than overwrite, so a silent change in either half is counted.
                if (!sameReadiness(state.renderReadiness!, outcome.stamp)) {
                    state.renderReadiness = outcome.stamp;
                    state.restamps++;
                }
                this.beginLoad_(name, state);
            },
            (err) => {
                state.readinessInFlight = false;
                log.error('residency', `cell "${name}" could not re-ready its programs`, err);
                if (!state.desired) this.step_(name);
            },
        );
    }

    private beginLoad_(name: string, state: CellState): void {
        this.setResidency_(state, 'publishing');
        state.publishedAt = performance.now();
        this.loadCount_++;
        this.run_(() => {
            const loading = this.host_.loadAdditive(name);
            // Urgent: do not spread over frames. Rushed after the load began; a host whose job has not started keeps
            // the request for it.
            if (state.urgent && this.policy_.slowStreaming !== 'budget') this.rush_(name);
            return loading;
        },
            () => {
                const now = performance.now();
                this.setResidency_(state, 'resident');
                state.failed = false;
                // Always sent: it also clears a rush that found no spread-out work.
                state.urgent = false;
                this.host_.urge?.(name, false);
                this.residencyEpoch_++;
                state.delivery = now - state.issuedAt;
                state.publishMs = now - state.publishedAt;
                if (state.demandedAt > 0) {
                    state.demandToResidentMs = now - state.demandedAt;
                    this.lastDemandToResident_ = state.demandToResidentMs;
                }
                if (state.proxy && state.desired && this.cells_.get(name) === state) {
                    // The near scene covers the cell now; a proxy in flight can stand down.
                    state.proxy.wanted = false;
                    state.proxy.retryAfter = undefined;
                    this.stepProxy_(state);
                }
                this.step_(name);
                this.pump_();
            },
            (err) => {
                // A failed load owns nothing (scene loads are transactional), so the cell returns to unloaded.
                this.setResidency_(state, 'unloaded');
                state.failed = true;
                log.error('residency', `cell "${name}" did not load`, err);
                this.pump_();
            },
        );
    }

    private beginUnload_(name: string, state: CellState): void {
        this.setResidency_(state, 'unloading');
        this.unloadCount_++;
        // `keepPersistent: false`: a cell's unload takes everything it brought, whatever scene persistence says.
        // Staggered over frames (hidden at once) unless clearing, when no frames may be left.
        this.run_(() => this.host_.unload(name, { keepPersistent: false, staggered: !this.clearing_ }),
            () => {
                this.setResidency_(state, 'unloaded');
                this.residencyEpoch_++;
                // A rush sent while clearing must not carry to the next arrival.
                this.host_.urge?.(name, false);
                if (this.cells_.get(name) !== state) return;
                // A returning source can already have made the next arrival urgent.
                if (!this.clearing_ && state.desired && state.urgent) this.host_.urge?.(name, true);
                this.step_(name);
            },
            (err) => {
                this.setResidency_(state, this.host_.isLoaded(name) ? 'resident' : 'unloaded');
                this.residencyEpoch_++;
                log.error('residency', `cell "${name}" did not unload`, err);
            },
        );
    }
}

/** @experimental */
export const WorldStreaming = defineResource<WorldStreamer>(null!, 'WorldStreaming');

export interface WorldResidencyView {
    readonly manifest: WorldManifest | null;
    readonly residencyEpoch: number;
    residencyOf(name: string): CellResidency;
}

export function worldResidencyView(app: App): WorldResidencyView | null {
    return app.hasResource(WorldStreaming) ? app.getResource(WorldStreaming) : null;
}
