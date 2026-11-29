// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    layerOrder.ts
 * @brief   How a sorting layer resolves the draws inside it — the JS mirror of
 *          the engine's `DrawList::layerOrder` (src/esengine/renderer/draw).
 *
 * The renderer decides this from two bitmasks and nothing else. Anything that has
 * to AGREE with what was drawn — the editor's picking, a gizmo that ranks
 * overlapping entities, a future runtime hit-test — has to ask the same question
 * of the same two masks, or it answers about a different image than the one on
 * screen. One rule, mirrored once, rather than each caller's idea of "on top".
 */

/** How one sorting layer resolves the draws inside it. */
export enum LayerOrder {
    /** Submission order, tie-broken by depth: the 2D default. */
    Painter = 0,
    /** World Y within the layer — lower on screen draws on top. */
    YSort = 1,
    /** The depth buffer, from each entity's z — the 2.5D opt-in. */
    Depth = 2,
}

function layerBit(layer: number): number {
    return Number.isInteger(layer) && layer >= 0 && layer < 32 ? 1 << layer : 0;
}

/** World draws outside the camera's 32 layer bits remain visible. */
export function layerVisibleToCamera(layer: number, mask: number): boolean {
    const bit = layerBit(layer);
    return bit === 0 || (bit & mask) !== 0;
}

/**
 * The one answer for @p layer, from two masks that are two spellings of the same
 * question. Y-sort is a depth PROJECTED from world Y and depth is the real thing,
 * so a layer declaring both has said two contradictory things: y-sort wins, which
 * is what the engine does, so a project that had it renders as it did. Layers
 * outside 0..31 have no bit and are therefore painter-ordered.
 */
export function layerOrderOf(layer: number, ySortMask: number, depthMask: number): LayerOrder {
    const bit = layerBit(layer);
    if ((ySortMask & bit) !== 0) return LayerOrder.YSort;
    if ((depthMask & bit) !== 0) return LayerOrder.Depth;
    return LayerOrder.Painter;
}

/**
 * How far in FRONT a draw sits within its layer — larger is nearer the viewer,
 * so ranking by this descending is "topmost first".
 *
 * The camera looks down -z, so a larger z is nearer; under y-sort the projected
 * depth is world Y inverted (lower on screen = nearer). Painter layers still
 * answer by z because the engine's sort key tie-breaks on it, and a scene that
 * puts one sprite in front of another with z means it — this is exactly the
 * ordering a person sees.
 */
export function layerFrontness(order: LayerOrder, worldY: number, worldZ: number): number {
    return order === LayerOrder.YSort ? -worldY : worldZ;
}

/**
 * The range the engine's sort key gives an order, which this mirror has to share:
 * ranking 200 above 300 here while the frame drew both clamped to 127 would pick
 * the sprite underneath. See `DrawCommand::orderBits`.
 */
export function clampDrawOrder(order: number): number {
    return Math.max(-128, Math.min(127, Math.trunc(order) || 0));
}

/**
 * The identity a draw presents to the frame once any enclosing `SortingGroup` has had
 * its say — the JS mirror of `RenderFrame::buildSortingGroups` and `pushBatchDraw`.
 *
 * @param groups  Enclosing groups, OUTERMOST first, disabled ones already dropped.
 *
 * The outermost group owns what the frame sees: nothing outside lands between two
 * members, which separate by their own order — or the block's, one nesting in.
 */
export function sortingIdentity(
    groups: ReadonlyArray<{ layer: number; order: number }>,
    ownLayer: number,
    ownOrder: number,
): { layer: number; orderInLayer: number; groupInner: number | null } {
    if (groups.length === 0) {
        return { layer: ownLayer, orderInLayer: ownOrder, groupInner: null };
    }
    return {
        layer: groups[0].layer,
        orderInLayer: groups[0].order,
        groupInner: groups.length > 1 ? groups[1].order : ownOrder,
    };
}

/** What a draw's place in the frame depends on: its layer, where it sits inside
 *  that layer, the layer's rule, and the two world coordinates either rule uses. */
export interface DrawRank {
    layer: number;
    /** The layer's RULE — how it resolves its contents. Not to be confused with
     *  `orderInLayer`, which is one draw's stated place inside it. */
    order: LayerOrder;
    /** `Sprite.order`: the author's explicit place within the layer, outranking
     *  whatever the rule would have inferred. 0 means nothing was stated. */
    orderInLayer: number;
    /** Where this draw sits inside its `SortingGroup`, or null when it is in none.
     *  See {@link sortingIdentity} — with a group, `layer`/`orderInLayer` are the
     *  GROUP's and this is what separates the members. */
    groupInner?: number | null;
    /** Opaque surfaces draw before blended content at the same layer and order. */
    opaque?: boolean;
    worldY: number;
    worldZ: number;
    /** Distance along a shared pick ray for a depth-tested hit. */
    hitDistance?: number;
}

/**
 * Positive when @p a ended up in FRONT of @p b — the order the frame resolved,
 * for anything that has to answer "which of these is on top" outside the renderer.
 *
 * The sorting layer normally decides, because a higher layer is simply painted
 * later. Two DEPTH layers are the exception, and not a special case bolted on: a
 * depth layer resolves per PIXEL, so an opaque draw nearer the camera occludes what a
 * later layer puts over it — that is the whole point of the 2.5D opt-in, and it is
 * what a paired pixel check proves (near sprite in the LOWER layer, still in
 * front). Ranking those two by layer would answer with the sprite that the depth
 * buffer rejected.
 */
export function compareDrawRank(a: DrawRank, b: DrawRank): number {
    if (a.order === LayerOrder.Depth && b.order === LayerOrder.Depth) {
        if (a.hitDistance !== undefined && b.hitDistance !== undefined) return b.hitDistance - a.hitDistance;
        return a.worldZ - b.worldZ;
    }
    if (a.layer !== b.layer) return a.layer - b.layer;
    // Below the layer and above the rule, exactly where the sort key puts it: a
    // stated order is the author overriding what the rule would infer, and the pick
    // has to agree or it selects the sprite that lost.
    const ao = clampDrawOrder(a.orderInLayer);
    const bo = clampDrawOrder(b.orderInLayer);
    if (ao !== bo) return ao - bo;
    if (!!a.opaque !== !!b.opaque) return a.opaque ? -1 : 1;
    // Above the rule, where the key spends those bits. Only when BOTH are grouped: a
    // group colliding with an ungrouped draw on layer AND order interleaves undefined —
    // that promise is about the group's own place.
    if (a.groupInner != null && b.groupInner != null) {
        const ai = clampDrawOrder(a.groupInner);
        const bi = clampDrawOrder(b.groupInner);
        if (ai !== bi) return ai - bi;
    }
    return layerFrontness(a.order, a.worldY, a.worldZ) - layerFrontness(b.order, b.worldY, b.worldZ);
}

/** One entity under the pointer, with everything its rank depends on. */
export interface PickCandidate<T> {
    entity: T;
    /** Where the frame put it: layer, that layer's rule, and the world coords it uses. */
    rank: DrawRank;
    /** Position in the World's iteration order: the paint order for equal depth. */
    index: number;
}

function comparePickCandidates<T>(a: PickCandidate<T>, b: PickCandidate<T>): number {
    return compareDrawRank(b.rank, a.rank) || b.index - a.index;
}

/**
 * Candidates ranked topmost-first, the way the RENDERER stacked them — the layer
 * rules via {@link compareDrawRank}, then later-drawn winning ties. Backwards
 * means a click selects what is hidden behind what the person aimed at.
 */
export function rankPickCandidates<T>(candidates: ReadonlyArray<PickCandidate<T>>): T[] {
    return [...candidates]
        .sort(comparePickCandidates)
        .map((c) => c.entity);
}

/** @internal Find the first ranked hit without sorting when the rank is a total order. */
export function firstRankedPick<T>(candidates: ReadonlyArray<PickCandidate<T>>): T | undefined {
    let best = candidates[0];
    if (candidates.length <= 1) return best?.entity;
    if (best.rank.order === LayerOrder.Depth) {
        const usesDistance = best.rank.hitDistance !== undefined;
        let bestDepth = usesDistance ? -best.rank.hitDistance! : best.rank.worldZ;
        for (const candidate of candidates) {
            const { rank } = candidate;
            if (rank.order !== LayerOrder.Depth || (rank.hitDistance !== undefined) !== usesDistance) {
                return rankPickCandidates(candidates)[0];
            }
            const depth = usesDistance ? -rank.hitDistance! : rank.worldZ;
            if (!Number.isFinite(depth)) return rankPickCandidates(candidates)[0];
            if (depth > bestDepth || (depth === bestDepth && candidate.index > best.index)) {
                best = candidate;
                bestDepth = depth;
            }
        }
        return best.entity;
    }
    for (const candidate of candidates) {
        const { rank } = candidate;
        // Depth can compare across layers, and group order only compares two
        // grouped draws. Keep the full ranking when those rules can interleave.
        if (rank.order === LayerOrder.Depth || rank.groupInner != null || !Number.isFinite(rank.layer)
            || !Number.isFinite(layerFrontness(rank.order, rank.worldY, rank.worldZ))) {
            return rankPickCandidates(candidates)[0];
        }
        if (comparePickCandidates(candidate, best) < 0) best = candidate;
    }
    return best.entity;
}
