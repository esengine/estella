// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * The GI lab's boxes as meshes with the files the dynamic GI reads beside them: for each box in <boxes.json>, `assets/meshes/box_<i>.esmesh`
 * (the built-in cube scaled to the box), `.esmeshsdf` and `.esmeshcards` — what an import with `dynamicGI` on writes.
 *
 *   node tools/render-lab/make_mesh_boxes.mjs <projectDir> <boxes.json>      boxes.json: [{ size: [x, y, z], colour: [r, g, b], emissive: [r, g, b] }]
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ROOT as root } from '../lib/repo.mjs';

const [project, boxesFile] = process.argv.slice(2);
const boxes = JSON.parse(readFileSync(boxesFile, 'utf8'));

// Beside the pipeline, whose node_modules resolve `esengine`; removed once loaded.
const out = path.join(root, 'pipeline', '.make-boxes.mjs');
await build({
    stdin: {
        contents: `
            export { builtinMeshTemplate } from ${JSON.stringify(path.join(root, 'sdk/src/asset/builtinMeshes.ts'))};
            export { encodeMesh } from ${JSON.stringify(path.join(root, 'sdk/src/asset/meshFormat.ts'))};
            export { bakeMeshSdf, encodeMeshSdf } from ${JSON.stringify(process.env.MESHSDF_SRC ? path.resolve(process.env.MESHSDF_SRC) : path.join(root, 'pipeline/src/assets/meshSdf.ts'))};
            export { bakeMeshCards } from ${JSON.stringify(path.join(root, 'pipeline/src/assets/meshCards.ts'))};
            export { encodeMeshCards } from ${JSON.stringify(path.join(root, 'sdk/src/gi/cardFormat.ts'))};
        `,
        resolveDir: root, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', outfile: out, external: ['esengine'], logLevel: 'error',
});
const T = await import(pathToFileURL(out).href);
rmSync(out, { force: true });

/**
 * Makes a box mesh a closed room: its vertices again, drawn in by `inner` (a factor an axis), their normals turned and their triangles
 * wound the other way, so the second surface faces into the room. One mesh, two shells, a wall's thickness between them.
 */
function hollow(mesh, inner) {
    const n = mesh.vertexCount, stride = mesh.vertexStride;
    const vertices = new Uint8Array(mesh.vertices.byteLength * 2);
    vertices.set(mesh.vertices, 0);
    vertices.set(mesh.vertices, mesh.vertices.byteLength);
    const view = new DataView(vertices.buffer);
    const position = mesh.channels.find((c) => c.semantic === 0), normal = mesh.channels.find((c) => c.semantic === 3);
    for (let v = n; v < 2 * n; v++) {
        for (let k = 0; k < 3; k++) {
            const at = v * stride + position.offset + k * 4;
            view.setFloat32(at, view.getFloat32(at, true) * inner[k], true);
            if (normal) { const nat = v * stride + normal.offset + k * 4; view.setFloat32(nat, -view.getFloat32(nat, true), true); }
        }
    }
    const indices = new mesh.indices.constructor(mesh.indices.length * 2);
    indices.set(mesh.indices, 0);
    for (let t = 0; t < mesh.indices.length; t += 3) {
        indices[mesh.indices.length + t] = mesh.indices[t] + n;
        indices[mesh.indices.length + t + 1] = mesh.indices[t + 2] + n;
        indices[mesh.indices.length + t + 2] = mesh.indices[t + 1] + n;
    }
    mesh.vertices = vertices; mesh.indices = indices; mesh.vertexCount = 2 * n;
    if (mesh.submeshes?.length) mesh.submeshes = [{ ...mesh.submeshes[0], indexCount: indices.length }];
}

const dir = path.join(project, 'assets', 'meshes');
mkdirSync(dir, { recursive: true });
boxes.forEach((b, i) => {
    const cube = T.builtinMeshTemplate('builtin:cube').build();
    const view = new DataView(cube.vertices.buffer, cube.vertices.byteOffset, cube.vertices.byteLength);
    const position = cube.channels.find((c) => c.semantic === 0);
    // The built-in cube is 100 across; the box is its size, so the vertices are scaled by size / 100 about the origin.
    for (let v = 0; v < cube.vertexCount; v++) {
        for (let k = 0; k < 3; k++) {
            const at = v * cube.vertexStride + position.offset + k * 4;
            view.setFloat32(at, view.getFloat32(at, true) * (b.size[k] / 100), true);
        }
    }
    cube.aabbMin = b.size.map((s) => -s / 2);
    cube.aabbMax = b.size.map((s) => s / 2);
    if (b.shell) hollow(cube, b.size.map((s) => (s - 2 * b.shell) / s));
    const name = `box_${i}`;
    writeFileSync(path.join(dir, `${name}.esmesh`), T.encodeMesh(cube));
    writeFileSync(path.join(dir, `${name}.esmeshsdf`), T.encodeMeshSdf(T.bakeMeshSdf(cube, { cellSize: 10 })));
    writeFileSync(path.join(dir, `${name}.esmeshcards`), T.encodeMeshCards(T.bakeMeshCards(cube, { cell: 25, maxResolution: 24, baseColor: b.colour, emissive: b.emissive })));
});
