// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** Leave room for new pages before retiring the ones drawn this frame. */
export const PAGE_SHARE = 0.85;

const FIT_STEP = 0.9;
const MIN_SHARE = 0.01;

/** Fit a complete quadtree cut to the atlas. Only regain range when there is room to spare. */
export function fitPageRange<T>(
    select: (share: number, limit: number) => T[], most: number, held: number,
): { share: number; nodes: T[] } {
    let share = Math.min(Math.max(held, MIN_SHARE), 1);
    let nodes = select(share, most);
    while (nodes.length > most && share > MIN_SHARE) {
        // A later frame clamps the held share to this floor. Test the same
        // value now so a stationary eye doesn't switch cuts on the next frame.
        share = Math.max(MIN_SHARE, share * FIT_STEP);
        nodes = select(share, most);
    }
    if (share < 1 && nodes.length <= most) {
        const up = Math.min(share / FIT_STEP, 1);
        const room = most * PAGE_SHARE;
        const more = select(up, room);
        if (more.length <= room) return { share: up, nodes: more };
    }
    return { share, nodes };
}

/** Find the finest permitted level whose complete cut fits, or keep the roots if the budget is smaller. */
export function fitPageFloor<T>(select: (floor: number) => T[], finest: number, coarsest: number,
                               fits: (nodes: readonly T[]) => boolean): { finest: number; nodes: T[] } {
    let tooFine = finest - 1;
    let nodes = select(coarsest);
    while (coarsest - tooFine > 1) {
        const floor = Math.floor((tooFine + coarsest) / 2);
        const candidate = select(floor);
        if (fits(candidate)) {
            coarsest = floor;
            nodes = candidate;
        } else {
            tooFine = floor;
        }
    }
    return { finest: coarsest, nodes };
}
