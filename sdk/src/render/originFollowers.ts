// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    originFollowers.ts
 * @brief   Work an optional subsystem does each time a camera's render origin is set.
 *
 * @details The camera calls these after it pushes the origin, beside its own per-frame updates. A subsystem that is not in the build adds none, so the
 *          camera does not import it: terrain re-anchors its mesh materials through here, and a package without terrain carries none of it.
 */

const followers: Array<() => void> = [];

/** Runs `follow` after every render-origin push. Adding the same function twice runs it once. */
export function addOriginFollower(follow: () => void): void {
    if (!followers.includes(follow)) followers.push(follow);
}

/** Runs the followers, in the order they were added. */
export function runOriginFollowers(): void {
    for (const follow of followers) follow();
}
