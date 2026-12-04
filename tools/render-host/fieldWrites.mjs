// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

/** Apply a route of inspector edits in the render host and optionally capture its last requested frame. */
export async function applyFieldWrites(api, writes, captureLastFrame = false) {
  const last = writes.length - 1;
  let frame = null;
  for (const [index, write] of writes.entries()) {
    const capture = captureLastFrame && index === last;
    const steps = write.steps ?? 40;
    if (capture && (!Number.isSafeInteger(steps) || steps < 1)) {
      throw new Error('A captured field write needs at least one frame');
    }
    api.setField(write.entity, write.component, write.key, 'asset', write.value);
    for (let i = 0; i < steps - Number(capture); i++) {
      await api.step(1, 1 / 60);
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    if (capture) {
      frame = await api.captureNextViewportPixels();
      if (!frame) throw new Error('captureNextViewportPixels: no pixels from the requested field-write frame');
    }
  }
  return { wrote: writes.map((write) => write.key).join(','), frame };
}
