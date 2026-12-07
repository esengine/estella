// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * Regenerate the mesh of the `tree-sway` scene: two quads facing +z, one above the other. The upper one says in its
 * second uv that it is the top of a tree (1, 0), the lower that it is held still (0, 0), so a Tree material moves
 * one and leaves the other where it was.
 *
 *   node tools/make-tree-sway-fixture.mjs
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodeMesh, packChannels, MeshChannel, MeshChannelType } from '../sdk/dist/index.node.js';
import { ROOT } from './lib/repo.mjs';

const MESH = path.join(ROOT, 'fixtures', 'scenes', 'tree-sway.esmesh');
const HALF = 20;
/** [lowest y, highest y, how high up the tree it says it is]. */
const QUADS = [[-60, -20, 0], [20, 60, 1]];

const { channels, vertexStride } = packChannels([
  { semantic: MeshChannel.Position, components: 3, type: MeshChannelType.Float32 },
  { semantic: MeshChannel.TexCoord0, components: 2, type: MeshChannelType.Float32 },
  { semantic: MeshChannel.Color, components: 4, type: MeshChannelType.UNorm8 },
  { semantic: MeshChannel.Normal, components: 3, type: MeshChannelType.Float32 },
  { semantic: MeshChannel.TexCoord1, components: 2, type: MeshChannelType.Float32 },
]);
const at = (semantic) => channels.find((c) => c.semantic === semantic).offset;
const vertexCount = QUADS.length * 4;
const vertices = new Uint8Array(vertexCount * vertexStride);
const view = new DataView(vertices.buffer);
const indices = [];
QUADS.forEach(([y0, y1, up], q) => {
  [[-HALF, y0], [HALF, y0], [HALF, y1], [-HALF, y1]].forEach(([x, y], k) => {
    const base = (q * 4 + k) * vertexStride;
    [x, y, 0].forEach((v, c) => view.setFloat32(base + at(MeshChannel.Position) + c * 4, v, true));
    [(x + HALF) / (2 * HALF), (y - y0) / (y1 - y0)].forEach((v, c) => view.setFloat32(base + at(MeshChannel.TexCoord0) + c * 4, v, true));
    for (let c = 0; c < 4; c++) view.setUint8(base + at(MeshChannel.Color) + c, 255);
    view.setFloat32(base + at(MeshChannel.Normal) + 8, 1, true);
    view.setFloat32(base + at(MeshChannel.TexCoord1), up, true);
  });
  indices.push(q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3);
});

writeFileSync(MESH, encodeMesh({
  channels, vertexStride, vertexCount, vertices,
  indices: Uint32Array.from(indices),
  aabbMin: [-HALF, QUADS[0][0], 0], aabbMax: [HALF, QUADS[1][1], 0],
}));
console.log(`wrote ${path.relative(ROOT, MESH)}`);
