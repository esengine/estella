// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { InputState, TouchPoint } from './input';

type Edges = Map<number, TouchPoint>;
// In the common case the per-id map already gives the entire ordered frame.
// Only an id collision needs a separate history, including the other fingers.
const histories = new WeakMap<Edges, TouchPoint[]>();
export function appendTouchEdge(edges: Edges, point: TouchPoint): void {
    let history = histories.get(edges);
    if (!history && edges.has(point.id)) {
        history = [...edges.values()];
        histories.set(edges, history);
    }
    history?.push(point);
    edges.set(point.id, point);
}

export function cancelTouchStart(input: InputState, id: number): void {
    if (!input.touches.delete(id)) return;
    const edges = input.touchesStarted;
    const history = histories.get(edges);
    const press = edges.get(id);
    if (history && press) {
        const index = history.indexOf(press);
        if (index >= 0) history.splice(index, 1);
    }
    edges.delete(id);
    // Any release under this id belongs to an earlier contact.
}

export function clearTouchEdges(edges: Edges): void {
    edges.clear();
    histories.delete(edges);
}

export function touchPresses(input: InputState): Iterable<TouchPoint> {
    return histories.get(input.touchesStarted) ?? input.touchesStarted.values();
}

export function touchReleases(input: InputState): Iterable<TouchPoint> {
    return histories.get(input.touchesEnded) ?? input.touchesEnded.values();
}

// A host can reuse an id before sampling. Keep the old gesture's press edge
// on its point rather than looking it up under the replacement gesture's id.
const endedPresses = new WeakMap<TouchPoint, TouchPoint | null>();
export function recordTouchEnd(point: TouchPoint, press: TouchPoint | undefined): void {
    endedPresses.set(point, press ?? null);
}
export function touchEndPress(point: TouchPoint, fallback: TouchPoint | undefined): TouchPoint | undefined {
    const press = endedPresses.get(point);
    return press === undefined ? fallback : press ?? undefined;
}
