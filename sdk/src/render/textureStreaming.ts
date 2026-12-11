// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    textureStreaming.ts
 * @brief   Holds each mesh texture at the size its views need, within the quality level's budget.
 *
 * @details The renderer says, for every texture a scene view drew a mesh with, how many texels across it needs for a texel to be about
 *          a pixel there (MeshPlugin, read through `renderer_takeTextureWants`). Four times a second this turns that into a size per
 *          texture — the next power of two above the need, never below `minEdge` nor above the file — and moves the textures that are
 *          the wrong size: decoded again from their file at the new size and put behind the same handle, so every material and
 *          renderer holding the handle sees it at once. A texture grows as soon as it is needed bigger and shrinks only after it has
 *          been needed smaller for a while, so a camera passing by does not make it go back and forth.
 *
 *          What it streams: textures decoded from a file that only meshes draw. A texture a sprite, a UI element, a tilemap, a particle
 *          or a trail also draws is put back at its size, since nothing measures what those need. A mesh texture is loaded no larger
 *          than 256 texels on a side to begin with (Assets.setTextureStreamingStart); a web build ships a small copy beside it
 *          (pipeline streamTail.ts), which is what is fetched then, so the file itself is downloaded only once a view needs more. A
 *          KTX2 file is cut at a level and not decoded again.
 */
import type { App, Plugin } from '../app/app';
import { PluginInstallations } from '../app/pluginInstallations';
import { defineSystem, Schedule } from '../ecs/system';
import { defineResource } from '../ecs/resource';
import { collectUnmeasuredTextures } from '../asset/liveAssetBindings';
import { playModeOnly } from '../ecs/env';
import { Assets } from '../asset/AssetPlugin';
import { bindTextureStreamingStart } from '../asset/Assets';
import { engineApi } from '../ecs/bridge/engineApi';
import { getTextureDimensions } from '../wasm/resourceManager';
import { platformNow } from '../platform';
import { Quality } from './qualityRuntime';
import type { QualityProfile } from './quality';
import { nextPowerOf2 } from '../math/scalar';

/** What the streamer keeps of one texture. @experimental */
export interface StreamedTexture {
    handle: number;
    /** The file's own size. */
    fullWidth: number;
    fullHeight: number;
    /** The longer side it is held at now. */
    edge: number;
    /** The most texels across a view asked for lately; 0 when none has drawn it for `unseenAfter`. */
    wanted: number;
    /** When a view last drew it, ms. */
    seenAt: number;
    /** Since when the size it should be has been smaller than the one it is, ms; -1 when it has not. */
    smallerSince: number;
}

/** @experimental */
export interface TextureStreamingOptions {
    /** No texture is held smaller than this on its longer side. */
    minEdge: number;
    /** The bytes the streamed textures may hold together; 0 is no cap. */
    budgetBytes: number;
    /** How long a texture must be needed smaller before it shrinks, ms. */
    shrinkAfter: number;
    /** How long a texture no view draws keeps the size it was needed at, ms; then it goes to `minEdge`. */
    unseenAfter: number;
}

/** @experimental */
export const TEXTURE_STREAMING_DEFAULTS: TextureStreamingOptions = { minEdge: 64, budgetBytes: 0, shrinkAfter: 3000, unseenAfter: 5000 };

const TEXTURE_STREAMING_INTERVAL_MS = 250;
const TEXTURE_STREAMING_IN_FLIGHT = 4;

/** @experimental */
export function textureStreamingOptionsOf(profile: Readonly<QualityProfile>): TextureStreamingOptions {
    return {
        minEdge: profile.textureStreamingMinEdge,
        budgetBytes: Math.max(0, profile.textureStreamingBudget) * 1024 * 1024,
        shrinkAfter: profile.textureStreamingShrinkMs,
        unseenAfter: profile.textureStreamingUnseenMs,
    };
}


/** The longer side a texture should be held at: the next power of two above what is wanted, between `minEdge` and the file. @experimental */
export function streamTargetEdge(fullEdge: number, wanted: number, minEdge: number): number {
    if (!(wanted > 0)) return Math.min(fullEdge, minEdge);
    return Math.min(fullEdge, Math.max(minEdge, nextPowerOf2(wanted)));
}

/** The bytes a texture held at `edge` on its longer side takes, with its chain, at four bytes a texel. @experimental */
export function streamedBytes(fullWidth: number, fullHeight: number, edge: number): number {
    const k = Math.min(1, edge / Math.max(fullWidth, fullHeight));
    const w = Math.max(1, Math.round(fullWidth * k)), h = Math.max(1, Math.round(fullHeight * k));
    return Math.round(w * h * 4 * 4 / 3);
}

/** A size to move a texture to. @experimental */
export interface StreamMove {
    handle: number;
    edge: number;
}

/**
 * What to move now: every texture whose size should change, the growing ones first and the most starved of those first, then the
 * shrinking ones. With a budget, the target sizes are first brought within it by halving the largest. A promotion waits until
 * the budget has room for it, accounting for pending moves. Writes `smallerSince` on the entries it judges.
 *
 * @experimental
 */
export function planStreaming(entries: readonly StreamedTexture[], now: number, options: TextureStreamingOptions,
                              pending?: ReadonlyMap<number, number>): StreamMove[] {
    const target = new Map<number, number>();
    for (const e of entries) {
        const wanted = now - e.seenAt > options.unseenAfter ? 0 : e.wanted;
        target.set(e.handle, pending?.get(e.handle) ?? streamTargetEdge(Math.max(e.fullWidth, e.fullHeight), wanted, options.minEdge));
    }
    let room = Infinity;
    if (options.budgetBytes > 0) {
        let total = 0, reserved = 0, minimum = 0;
        for (const e of entries) {
            total += streamedBytes(e.fullWidth, e.fullHeight, target.get(e.handle)!);
            const reservedEdge = Math.max(e.edge, pending?.get(e.handle) ?? 0);
            reserved += streamedBytes(e.fullWidth, e.fullHeight, reservedEdge);
            minimum += streamedBytes(e.fullWidth, e.fullHeight, options.minEdge);
        }
        const budget = Math.max(options.budgetBytes, minimum);
        room = budget - reserved;
        while (total > budget) {
            let worst: StreamedTexture | null = null, worstBytes = 0;
            for (const e of entries) {
                if (pending?.has(e.handle)) continue;
                const edge = target.get(e.handle)!;
                if (edge <= options.minEdge) continue;
                const b = streamedBytes(e.fullWidth, e.fullHeight, edge);
                if (b > worstBytes) { worst = e; worstBytes = b; }
            }
            if (!worst) break;
            const halved = Math.max(options.minEdge, target.get(worst.handle)! / 2);
            total += streamedBytes(worst.fullWidth, worst.fullHeight, halved) - worstBytes;
            target.set(worst.handle, halved);
        }
    }
    const grow: Array<StreamMove & { starved: number; bytes: number }> = [];
    const shrink: StreamMove[] = [];
    for (const e of entries) {
        if (pending?.has(e.handle)) continue;
        const edge = target.get(e.handle)!;
        if (edge > e.edge) {
            e.smallerSince = -1;
            const bytes = room === Infinity ? 0
                : streamedBytes(e.fullWidth, e.fullHeight, edge) - streamedBytes(e.fullWidth, e.fullHeight, e.edge);
            grow.push({ handle: e.handle, edge, starved: edge / e.edge, bytes });
        } else if (edge < e.edge) {
            if (e.smallerSince < 0) e.smallerSince = now;
            if (now - e.smallerSince >= options.shrinkAfter) shrink.push({ handle: e.handle, edge });
        } else {
            e.smallerSince = -1;
        }
    }
    grow.sort((a, b) => b.starved - a.starved);
    const moves: StreamMove[] = [];
    for (const { handle, edge, bytes } of grow) {
        if (bytes > room) continue;
        room -= bytes;
        moves.push({ handle, edge });
    }
    return moves.concat(shrink);
}

export function planRestore(held: readonly Pick<StreamedTexture, 'handle' | 'fullWidth' | 'fullHeight' | 'edge'>[], busy: ReadonlySet<number>): number[] {
    const share = (t: Pick<StreamedTexture, 'fullWidth' | 'fullHeight' | 'edge'>): number => t.edge / Math.max(t.fullWidth, t.fullHeight);
    return held.filter((t) => share(t) < 1 && !busy.has(t.handle)).sort((a, b) => share(a) - share(b)).map((t) => t.handle);
}

/** What streaming is doing, for a profiler and a check. @experimental */
export class TextureStreaming {
    readonly textures = new Map<number, StreamedTexture>();
    /** Textures something other than a mesh draws, left at their size. */
    readonly held = new Set<number>();
    /** Textures whose current acquisition refused a bounded resize or a full-size restore. */
    readonly refused = new Set<number>();
    /** Textures being put back at their size because something other than a mesh draws them. */
    readonly restoring = new Set<number>();
    moves = 0;
    failures = 0;
    inFlight = 0;
    enabled = false;

    /** The bytes the streamed textures take now, and would at their files' sizes. */
    bytes(): { now: number; full: number } {
        let now = 0, full = 0;
        for (const t of this.textures.values()) {
            now += streamedBytes(t.fullWidth, t.fullHeight, t.edge);
            full += streamedBytes(t.fullWidth, t.fullHeight, Math.max(t.fullWidth, t.fullHeight));
        }
        return { now, full };
    }
}

/** @experimental */
export const TextureStreamingRes = defineResource<TextureStreaming>(new TextureStreaming(), 'TextureStreaming');

/** @experimental */
export class TextureStreamingPlugin implements Plugin {
    name = 'textureStreaming';
    private readonly subscriptions_ = new PluginInstallations<() => void>();

    build(app: App): void {
        this.cleanup(app);
        const state = new TextureStreaming();
        app.insertResource(TextureStreamingRes, state);
        const world = app.world;
        let last = 0, lastHeld = -Infinity, owed = false, seenSmall = 0;
        const moving = new Map<number, number>();
        let sampledPipeline: App['pipeline'] = null;
        let sampledFrame = 0;
        let screenWants = new Map<number, number>();
        const wantsSincePlan = new Map<number, number>();
        const refusals = new Map<number, { binding: object; resize?: true; restore?: true }>();
        const rememberRefusal = (handle: number, binding: object, kind: 'resize' | 'restore'): void => {
            const previous = refusals.get(handle);
            const entry = previous?.binding === binding ? previous : { binding };
            entry[kind] = true;
            refusals.set(handle, entry);
            state.refused.add(handle);
        };
        const activeProfile = (api = engineApi(app)): Readonly<QualityProfile> | null => {
            const quality = app.hasResource(Quality) ? app.getResource(Quality) : null;
            return quality?.enabled && quality.profile.textureStreaming && api?.renderer_takeTextureWants ? quality.profile : null;
        };
        const startEdge = () => activeProfile()?.textureStreamingStartEdge ?? 0;
        let detach: (() => void) | undefined;
        const stop = app.onResourceChange(Assets, assets => {
            detach?.();
            detach = assets && bindTextureStreamingStart(assets, startEdge);
        });
        this.subscriptions_.set(app, () => { stop(); detach?.(); });

        const parse = (raw: string): Map<number, number> => {
            const out = new Map<number, number>();
            if (!raw) return out;
            for (const pair of raw.split(',')) {
                const cut = pair.indexOf(':');
                if (cut > 0) out.set(Number(pair.slice(0, cut)), Number(pair.slice(cut + 1)));
            }
            return out;
        };

        const fieldTextures = new Set<number>();
        const collectWants = (sample: ReadonlyMap<number, number>): void => {
            for (const [handle, side] of sample) wantsSincePlan.set(handle, Math.max(side, wantsSincePlan.get(handle) ?? 0));
        };

        app.addSystemToSchedule(Schedule.Last, defineSystem([], () => {
            const api = engineApi(app);
            const profile = activeProfile(api);
            state.enabled = profile !== null;
            if (!api?.renderer_takeTextureWants || !app.hasResource(Assets)) return;
            const pipeline = app.pipeline;
            const onDemand = profile && pipeline?.demand.enabled ? pipeline : null;
            if (onDemand !== sampledPipeline) {
                sampledPipeline = onDemand;
                sampledFrame = 0;
                screenWants.clear();
                wantsSincePlan.clear();
            }
            const drew = onDemand !== null && onDemand.completedScreenFrames !== sampledFrame;
            if (drew) {
                // The renderer aggregates until read. Sample each submitted frame to keep the last screen's requests
                // distinct from textures visible earlier in the planning interval.
                sampledFrame = onDemand.completedScreenFrames;
                screenWants = parse(api.renderer_takeTextureWants());
                collectWants(screenWants);
            }
            const now = platformNow();
            const interval = profile?.textureStreamingIntervalMs ?? TEXTURE_STREAMING_INTERVAL_MS;
            if (now - last < interval) return;
            last = now;
            const inFlight = profile?.textureStreamingInFlight ?? TEXTURE_STREAMING_IN_FLIGHT;

            const assets = app.getResource(Assets);
            const loader = assets.getTextureLoader();
            for (const handle of state.textures.keys()) {
                if (!assets.textureResizable(handle)) state.textures.delete(handle);
            }
            for (const [handle, refusal] of refusals) {
                if (loader.streamingBinding(handle) !== refusal.binding || !assets.textureResizable(handle)) {
                    owed ||= refusal.restore === true;
                    refusals.delete(handle);
                    state.refused.delete(handle);
                }
            }
            const putBack = (handle: number): void => {
                const binding = loader.streamingBinding(handle);
                if (!binding || refusals.get(handle)?.restore || moving.has(handle) || loader.isResizing(handle)) return;
                const full = loader.fullSize(handle);
                const refuse = (): void => {
                    if (loader.streamingBinding(handle) === binding) {
                        state.failures++;
                        rememberRefusal(handle, binding, 'restore');
                    }
                };
                state.restoring.add(handle);
                state.inFlight++;
                void assets.resizeTexture(handle, 0).then((size) => {
                    if (size && loader.streamingBinding(handle) === binding) app.pipeline?.demand.request();
                    if (!size || (full && (size.width < full.width || size.height < full.height))) refuse();
                }, refuse)
                    .finally(() => { state.inFlight--; state.restoring.delete(handle); });
            };
            if (loader.startedSmall !== seenSmall) { seenSmall = loader.startedSmall; owed = true; }
            if (!profile) {
                state.textures.clear();
                if (!owed || state.inFlight > state.restoring.size) return;
                const held: Pick<StreamedTexture, 'handle' | 'fullWidth' | 'fullHeight' | 'edge'>[] = [];
                for (const handle of loader.resizableHandles()) {
                    const full = loader.fullSize(handle), size = getTextureDimensions(handle);
                    if (full && size && !refusals.get(handle)?.restore) held.push({ handle, fullWidth: full.width, fullHeight: full.height, edge: Math.max(size.width, size.height) });
                }
                const back = planRestore(held, state.restoring);
                if (back.length === 0 && state.restoring.size === 0) owed = false;
                for (const handle of back.slice(0, Math.max(0, inFlight - state.inFlight))) putBack(handle);
                return;
            }
            owed = true;
            if (now - lastHeld > interval * 8) {
                fieldTextures.clear();
                collectUnmeasuredTextures(world, fieldTextures);
                lastHeld = now;
            }
            state.held.clear();
            for (const handle of fieldTextures) state.held.add(handle);
            for (const handle of loader.importedSizeReaders.keys()) state.held.add(handle);

            if (onDemand) {
                if (!drew) collectWants(parse(api.renderer_takeTextureWants()));
                // Skipped frames keep the last drawn view on screen, including its texture requirements.
                collectWants(screenWants);
            }
            const wants = onDemand ? wantsSincePlan : parse(api.renderer_takeTextureWants());
            for (const [handle, side] of wants) {
                if (state.held.has(handle)) { state.textures.delete(handle); continue; }
                if (refusals.get(handle)?.resize) continue;
                let entry = state.textures.get(handle);
                if (!entry) {
                    if (!assets.textureResizable(handle)) continue;
                    const size = assets.textureFullSize(handle) ?? getTextureDimensions(handle);
                    if (!size || size.width <= 0 || size.height <= 0) continue;
                    const held = getTextureDimensions(handle);
                    entry = { handle, fullWidth: size.width, fullHeight: size.height, edge: held ? Math.max(held.width, held.height) : Math.max(size.width, size.height), wanted: 0, seenAt: now, smallerSince: -1 };
                    state.textures.set(handle, entry);
                } else if (!moving.has(handle)) {
                    const full = assets.textureFullSize(handle), held = getTextureDimensions(handle);
                    if (full) { entry.fullWidth = full.width; entry.fullHeight = full.height; }
                    if (held) entry.edge = Math.max(held.width, held.height);
                }
                entry.wanted = entry.seenAt === now ? Math.max(entry.wanted, side) : side;
                entry.seenAt = now;
            }
            wantsSincePlan.clear();
            for (const handle of state.held) {
                state.textures.delete(handle);
                const full = assets.textureFullSize(handle), now_ = getTextureDimensions(handle);
                if (full && now_ && (now_.width < full.width || now_.height < full.height) && state.inFlight < inFlight && !state.restoring.has(handle)) putBack(handle);
            }

            const options = textureStreamingOptionsOf(profile);
            const entries = [...state.textures.values()];
            const pending = new Map(moving);
            for (const e of entries) {
                if (!pending.has(e.handle) && (state.restoring.has(e.handle) || loader.isResizing(e.handle))) {
                    pending.set(e.handle, e.edge);
                }
            }
            for (const move of planStreaming(entries, now, options, pending)) {
                if (state.inFlight >= inFlight) break;
                const entry = state.textures.get(move.handle)!;
                const binding = loader.streamingBinding(move.handle);
                if (!binding) continue;
                const current = () => loader.streamingBinding(move.handle) === binding
                    && state.textures.get(move.handle) === entry && !loader.importedSizeReaders.has(move.handle);
                const full = Math.max(entry.fullWidth, entry.fullHeight);
                state.inFlight++;
                moving.set(move.handle, move.edge);
                const failed = (): void => {
                    if (current()) { state.failures++; state.textures.delete(move.handle); }
                };
                void assets.resizeTexture(move.handle, move.edge >= full ? 0 : move.edge).then((size) => {
                    if (!current()) return;
                    if (size && screenWants.has(move.handle)) app.pipeline?.demand.request();
                    if (size && Math.max(size.width, size.height) > move.edge && move.edge < full) {
                        // It could not be made that small, and asking again would decode it again for nothing.
                        entry.edge = Math.max(size.width, size.height);
                        rememberRefusal(move.handle, binding, 'resize');
                        state.textures.delete(move.handle);
                    } else if (size) { entry.edge = Math.max(size.width, size.height); state.moves++; }
                    else failed();
                }, failed)
                    .finally(() => { state.inFlight--; moving.delete(move.handle); });
            }
        }, { name: 'TextureStreamingSystem' }), { runIf: playModeOnly });
    }

    cleanup(app?: App): void { this.subscriptions_.take(app)?.(); }
}

/** @experimental */
export const textureStreamingPlugin: Plugin = new TextureStreamingPlugin();
