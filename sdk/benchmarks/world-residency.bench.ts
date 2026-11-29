// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { bench, describe } from 'vitest';
import { WorldStreamer } from '../src/residency/WorldStreamer';
import { desiredResidency, type ResidencySource, type WorldCell } from '../src/residency/cells';
import { cutWorld, resolvePrefabRoots } from '../src/residency/cutWorld';
import { StreamPlane } from '../src/residency/components';
import type { SceneData } from '../src/scene/scene';

describe('world partition / 950 placed prefab instances', async () => {
    const children = Array.from({ length: 24 }, (_, i) => `child${i}`);
    const transform = (x: number, y: number, z: number) => ({ type: 'Transform', data: { position: { x, y, z } } });
    const prefab = { version: '2', name: 'Kit', rootEntityId: 'root', entities: [
        { prefabEntityId: 'root', name: 'Kit', visible: true, parent: null, children, components: [transform(0, 0, 0)] },
        ...children.map((id, i) => ({ prefabEntityId: id, name: id, visible: true, parent: 'root', children: [],
            components: [transform(i * 12, i * 7, 300 + i * 29),
                { type: i % 2 ? 'MeshRenderer' : 'Sprite', data: { texture: 'assets/kit.png' } }],
        })),
    ] };
    const edit = (prefabEntityId: string, propertyName: string, value: unknown) =>
        ({ type: 'property', componentType: 'Transform', prefabEntityId, propertyName, value });
    const instances = Array.from({ length: 950 }, (_, i) => ({
        id: i + 3, name: `Kit ${i}`, prefab: 'kit', parent: null, added: [], removed: [],
        overrides: [
            edit('root', 'position', { x: (i % 38) * 600 + 420, y: Math.floor(i / 38) * 600 + 420, z: Math.floor(i / 38) * 600 + 420 }),
            edit('root', 'scale', { x: 1, y: 1 + i % 3 / 5, z: 1 + i % 3 / 5 }),
            ...(i % 19 === 0 ? [
                edit('child20', 'position', { x: 900, y: 1000, z: 1100 }),
                { type: 'component_added', prefabEntityId: 'child20', componentData: { type: 'ThirdPersonCamera', data: { target: 2 } } },
            ] : []),
        ],
    }));
    const entityFieldsOf = (type: string) => type === 'ThirdPersonCamera' ? ['target'] : [];
    for (const plane of [StreamPlane.Ground, StreamPlane.Screen]) {
        const scene = { version: 4, name: 'main', entities: [
            { id: 1, name: 'World', parent: null, children: [], components: [{ type: 'StreamedWorld', data: { cellSize: 600, plane } }] },
            { id: 2, name: 'Persistent row', parent: null, children: [], components: [] },
            ...instances,
        ] } as unknown as SceneData;
        const resolvePrefab = await resolvePrefabRoots(scene, async () => prefab);
        const cut = () => cutWorld(scene, 'main', { resolvePrefab, entityFieldsOf });
        const result = cut();
        if (result?.errors.length !== 0 || result.manifest.cells.length !== 950 || result.manifest.persistentRefs.join(',') !== '2') {
            throw new Error('The prefab partition fixture must keep its cells and effective persistent reference');
        }
        bench(plane === StreamPlane.Ground ? 'partition in XZ' : 'partition in XY', () => { cut(); });
    }
});

function worldGrid(side: number, farDistance?: number): WorldCell[] {
    return Array.from({ length: side * side }, (_, i) => {
        const x = i % side, z = Math.floor(i / side);
        return {
            name: `cell_${x}_${z}`, path: `world/${x}_${z}.json`, x, z, minX: 600 * x, minZ: 600 * z,
            maxX: 600 * (x + 1), maxZ: 600 * (z + 1), entityCount: 1, rootCount: 1,
            ...(farDistance === undefined ? {} : { proxy: `world/${x}_${z}.far.json` }),
        };
    });
}

// Time reconciliation after publication has settled. Scene I/O and status reporting are outside the timed loop.
async function settledWorld(side: number, radius: number, centers: readonly number[], farDistance?: number) {
    const cells = worldGrid(side, farDistance);
    const loaded = new Set<string>();
    const streamer = new WorldStreamer({
        register() {}, async prepare() {}, discardPrepared: () => 0,
        async loadAdditive(name) { loaded.add(name); }, async unload(name) { loaded.delete(name); },
        isLoaded: name => loaded.has(name),
    });
    await streamer.loadManifest({ version: 1, scene: 'main', cellSize: 600, persistentRefs: [], cells, farDistance });
    const poses: ResidencySource[][] = [-12, -6, 6, 12].map(dx => centers.map(index => {
        const center = (index + 0.5) * 600;
        return { x: center + dx, z: center - dx, loadRadius: radius, unloadRadius: radius * 1.05, prefetchRadius: radius };
    }));
    streamer.update(poses[0]!);
    await new Promise(resolve => setTimeout(resolve, 0));
    streamer.update(poses[0]!);
    const status = streamer.status();
    if (!loaded.size || status.residentCells.length !== status.desiredCells.length
        || loaded.size !== status.residentCells.length + status.proxyCells.length
        || (farDistance !== undefined && status.proxyCells.length === 0)) {
        throw new Error('Residency fixture did not settle');
    }
    return { streamer, poses };
}

describe('world residency ordering / 4096 cells / mixed source radii', () => {
    const cells = worldGrid(64);
    const resident = new Set(cells.filter((_, i) => i % 7 === 0).map(cell => cell.name));
    const restoring = new Set(cells.filter((_, i) => i % 17 === 0).map(cell => cell.name));
    const poses: ResidencySource[][] = [0, 24, -35, 52].map(offset => [
        { x: 19200 + offset, z: 19200 - offset, loadRadius: 9600, unloadRadius: 10000, prefetchRadius: 13800 },
        ...Array.from({ length: 23 }, (_, i) => ({
            x: 520 + i * 1570 + offset, z: 1200 + (i * 8753) % 36000 - offset,
            loadRadius: 420, unloadRadius: 620, prefetchRadius: 840,
        })),
    ]);
    let position = 0;
    bench('order cells requested by wide and narrow sources', () => {
        position = (position + 1) % poses.length;
        desiredResidency(cells, poses[position]!, resident, restoring);
    }, { time: 600, warmupTime: 100 });
});

for (const centers of [[64], [2, 125]]) {
    describe(`far proxy residency / 16384 cells / ${centers.length} source(s)`, async () => {
        const { streamer, poses } = await settledWorld(128, 500, centers, 1200);
        let position = 0;
        bench('move inside the settled view', () => {
            position = (position + 1) % poses.length;
            streamer.update(poses[position]!);
        }, { time: 600, warmupTime: 100 });
    });
}

const workloads = [
    [4, 500, [2]], [10, 500, [5]], [32, 500, [16]],
    [10, Infinity, [5]], [32, 500, [2, 29]],
] as const;
for (const [side, radius, centers] of workloads) {
    describe(`world residency / ${side * side} cells / radius ${radius} / ${centers.length} source(s)`, async () => {
        const { streamer, poses } = await settledWorld(side, radius, centers);
        let position = 0;
        bench('stationary source', () => { streamer.update(poses[0]!); });
        bench('moving within the resident neighbourhood', () => {
            position = (position + 1) % poses.length;
            streamer.update(poses[position]!);
        });
    });
}
