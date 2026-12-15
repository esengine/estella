// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Playwright serializes this function into the paused page. Keep it self-contained.
export async function settleRender({ attempts = 1200, delay = 30 } = {}) {
  const c = globalThis.__estellaCooked;
  let last = -1, same = 0, draws, baking, waiting, preview;
  for (let i = 0; i < attempts; i++) {
    await c.step(2, 1 / 60);
    const r = c.render();
    draws = (r['batch.draws'] ?? 0) + (r['render.shadow.draws'] ?? 0);
    baking = c.bakes?.().length ?? 0;
    waiting = r['render.draws.waitingForProgram'] ?? 0;
    preview = r['render.mesh.previewing'] ?? 0;
    // A material preview still draws geometry, often in exactly the same
    // batches. Unused queued variants need not delay an otherwise ready scene.
    const ready = !baking && !waiting && !preview;
    same = ready && draws > 0 && draws === last ? same + 1 : 0;
    last = draws;
    if (same >= 20) return i;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
  }
  throw new Error(`Render did not settle (${draws} draws, ${baking} bakes, ${waiting} waiting draws, ${preview} preview meshes)`);
}
