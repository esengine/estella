// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
// Compare light and detail in matching parts of the fixed aerial composition.
// Accept paths, never copy a reference into the project or into its runtime.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
const { PNG } = createRequire(new URL('../../../pipeline/package.json', import.meta.url))('pngjs');
const regions = {
  glitter: [.59, .04, .84, .42], ocean: [.84, .56, .985, .91], ridge: [.15, .18, .3, .31],
  foreground: [.02, .81, .16, .97], rock: [.178, .41, .274, .51], sand: [.30, .735, .36, .792],
  breakers: [.404, .55, .53, .76], reef: [.46, .31, .55, .44],
};
export function measure(frame) {
  const { width, height, data } = frame;
  const report = {};
  const round = x => Math.round(x * 100) / 100;
  const value = i => (data[i] * .2126 + data[i + 1] * .7152 + data[i + 2] * .0722);
  // Contrast across one display pixel at the same angular scale in all images.
  const d = width / 1440, step = Math.floor(d);
  for (const [region, [l, t, r, b]] of Object.entries(regions)) {
    let n = 0, sum = 0, highlight = 0, clipped = 0, edge = 0;
    const rgb = [0, 0, 0];
    for (let y = Math.floor(height * t); y < height * b; y++) {
      for (let x = Math.floor(width * l); x < width * r; x++) {
        const i = (y * width + x) * 4, v = value(i);
        for (let k = 0; k < 3; k++) rgb[k] += data[i + k];
        sum += v;
        highlight += Number(v > 215);
        clipped += Number(Math.min(data[i], data[i + 1], data[i + 2]) >= 250);
        for (const stride of [4, width * 4]) {
          edge += Math.abs(value(i + step * stride) - v) * (1 - d + step)
                + Math.abs(value(i + (step + 1) * stride) - v) * (d - step);
        }
        n++;
      }
    }
    report[region] = { rgb: rgb.map(c => Math.round(c / n)).join(' '), luma: round(sum / n),
      edge: round(edge / (2 * n)), brightPercent: round(100 * highlight / n), clippedPercent: round(100 * clipped / n) };
  }
  return report;
}
for (const filename of process.argv.slice(2)) {
  const frame = PNG.sync.read(readFileSync(filename));
  console.log(basename(filename), frame.width, frame.height);
  console.table(measure(frame));
}
