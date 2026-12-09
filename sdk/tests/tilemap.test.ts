// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    Tilemap,
    TilemapLayer,
    TilemapAPI,
} from '../src/tilemap';
// Not on the subpath: binding the API to an engine is the plugin's, not a game's.
import { createTilemapAPI, initTilemapAPI, shutdownTilemapAPI } from '../src/tilemap/tilemapAPI';
import type { EngineApi } from '../src/ecs/bridge/engineApi';
import type { LoadedTilemapSource } from '../src/tilemap/tilesetCache';
import {
    loadTiledMap, parseTmjJson, parseTmjWithExternals, resolveRelativePath, loadTiledCollisionObjects,
    generateLayerCollision, generateObjectCollision, spawnObjectRegion, isCollisionObjectGroup, decodeTiledGid,
    packCollectionGrid,
    type TiledObjectData, type TiledObjectGroupData,
} from '../src/tilemap/tiledLoader';
import type { TiledMapData } from '../src/tilemap/tiledLoader';
import { resolveTilesetModel } from '../src/tilemap/tilesetResolve';
import type { TilesetAsset } from '../src/tilemap/tilesetAsset';
import { mergeCollisionTiles } from '../src/tilemap/collisionMerge';
import { TILE_ID_MASK, tileFlagsOf, tileIdOf } from '../src/tilemap/tileBits';
import { TilemapAssetLoader } from '../src/asset/loaders/TilemapAssetLoader';
import type { LoadContext } from '../src/asset/AssetLoader';
import { BodyType, RigidBody2D, BoxCollider2D, CircleCollider2D, PolygonCollider2D, ChainCollider2D } from '../src/physics/PhysicsComponents';
import { Canvas, clearUserComponents, Transform, Marker } from '../src/ecs/component';
import type { World } from '../src/ecs/world';
import type { Entity } from '../src/types';

it('accepts complete chunk rows and rejects an undersized or invalid chunk upload', () => {
    const alloc = vi.fn(() => 8);
    const upload = vi.fn();
    const heap = new Uint8Array(64);
    const tiles = createTilemapAPI({
        _malloc: alloc, _free: vi.fn(), HEAPU8: heap,
        tilemap_initLayer: vi.fn(), tilemap_setChunkTiles: upload,
    } as unknown as EngineApi);
    const cells = Uint16Array.of(1, 2, 0x6003, 4, 5);
    tiles.setChunkTiles(1, -1, 0, cells.subarray(0, 3), 2, 2);
    tiles.setChunkTiles(1, -1, 0, cells, 1.5, 2);
    tiles.setChunkTiles(1, -1, 0, cells, -1, 2);
    expect(alloc).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();

    tiles.setChunkTiles(1, -1, 0, cells, 2, 2);
    expect(alloc).toHaveBeenCalledTimes(1);
    expect(alloc).toHaveBeenCalledWith(8);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(1, -1, 0, 8, 2, 2);
    expect(new Uint16Array(heap.buffer, 8, 4)).toEqual(cells.subarray(0, 4));

    alloc.mockReturnValueOnce(0);
    tiles.setChunkTiles(1, -1, 0, cells, 2, 2);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(heap.subarray(0, 8)).toEqual(new Uint8Array(8));
});

it('imports chunk text through the matching world binding and releases the byte buffer', () => {
    const registry = {};
    const heap = new Uint8Array(64);
    const importString = vi.fn(() => true);
    const importBytes = vi.fn(() => true);
    const free = vi.fn();
    const engine: EngineApi = {
        _malloc: () => 8, _free: free, HEAPU8: heap,
        tilemap_initLayerInWorld: vi.fn(),
        tilemap_importChunksFromBytes: vi.fn(() => true),
        tilemap_importChunksInWorld: importString,
        tilemap_importChunksFromBytesInWorld: importBytes,
    };
    const scoped = createTilemapAPI(engine, registry);
    expect(scoped.importChunks(10, 'VE1BUA==')).toBe(true);
    expect(importBytes).toHaveBeenCalledWith(registry, 10, 8, 8);
    expect(heap.subarray(8, 16)).toEqual(new TextEncoder().encode('VE1BUA=='));
    expect(free).toHaveBeenCalledWith(8);
    expect(importString).not.toHaveBeenCalled();

    const legacyWorld = createTilemapAPI({ ...engine, tilemap_importChunksFromBytesInWorld: undefined }, registry);
    expect(legacyWorld.importChunks(10, 'VE1BUA==')).toBe(true);
    expect(importString).toHaveBeenCalledWith(registry, 10, 'VE1BUA==');
    expect(engine.tilemap_importChunksFromBytes).not.toHaveBeenCalled();
});

it('does not borrow the active host layer when an older world binding lacks an operation', () => {
    const hostExport = vi.fn(() => 'editor chunks');
    const hostIndex = vi.fn(() => 0);
    const hostRead = vi.fn(() => 9);
    const hostWrite = vi.fn();
    const hostUpload = vi.fn();
    const hostRemove = vi.fn();
    const inWorldExport = vi.fn(() => 'preview chunks');
    const registry = {};
    const alloc = vi.fn(() => 8);
    const engine: EngineApi = {
        HEAPU8: new Uint8Array(64), _malloc: alloc, _free: vi.fn(),
        tilemap_initLayerInWorld: vi.fn(),
        tilemap_readChunkIndex: hostIndex,
        tilemap_readChunkTiles: vi.fn(() => true),
        tilemap_getTile: hostRead,
        tilemap_setTile: hostWrite,
        tilemap_setTiles: hostUpload,
        tilemap_removeChunk: hostRemove,
        tilemap_exportChunks: hostExport,
        tilemap_getGeneration: () => 12,
        tilemap_getEditRevision: () => 34,
    };
    const scoped = createTilemapAPI({ ...engine, tilemap_exportChunksInWorld: inWorldExport }, registry);
    expect(scoped.readCollisionChunks(10, null)).toBeNull();
    expect(scoped.exportChunks(10)).toBe('preview chunks');
    expect(inWorldExport).toHaveBeenCalledWith(registry, 10);
    expect(scoped.getGeneration(10)).toBeUndefined();
    expect(scoped.getEditRevision(10)).toBeUndefined();
    expect(scoped.getTile(10, 2, 3)).toBe(0);
    scoped.setTile(10, 2, 3, 4);
    scoped.setTiles(10, Uint16Array.of(4));
    scoped.removeChunk(10, 0, 0);
    expect(createTilemapAPI(engine, registry).exportChunks(10)).toBe('');
    for (const host of [hostIndex, hostExport, hostRead, hostWrite, hostUpload, hostRemove]) expect(host).not.toHaveBeenCalled();
    expect(alloc).not.toHaveBeenCalled();

    const legacyCore: EngineApi = { ...engine };
    delete legacyCore.tilemap_initLayerInWorld;
    const legacy = createTilemapAPI(legacyCore, registry);
    expect(legacy.exportChunks(10)).toBe('editor chunks');
    expect(legacy.getTile(10, 2, 3)).toBe(9);
});

describe('Tilemap Components', () => {
    beforeEach(() => {
        clearUserComponents();
    });

    describe('Tilemap component', () => {
        it('should be defined with correct name', () => {
            expect(Tilemap._name).toBe('Tilemap');
        });

        it('should have correct defaults', () => {
            expect(Tilemap._default).toEqual({
                source: '',
            });
        });

        it('should not be a builtin', () => {
            expect(Tilemap._builtin).toBe(false);
        });
    });

    describe('TilemapLayer component', () => {
        it('should be defined with correct name', () => {
            expect(TilemapLayer._name).toBe('TilemapLayer');
        });

        it('should be a C++ builtin', () => {
            expect(TilemapLayer._builtin).toBe(true);
        });

        it('should have tileset field defaulting to 0', () => {
            expect(TilemapLayer._default.tileset).toBe(0);
        });

        it('should have a tilesetColumns default', () => {
            expect(TilemapLayer._default.tilesetColumns).toBe(1);
        });

        it('should have cellSize defaulting to 32x32', () => {
            expect(TilemapLayer._default.cellSize).toEqual({ x: 32, y: 32 });
        });

        it('should have correct defaults', () => {
            expect(TilemapLayer._default).toEqual({
                cellSize: { x: 32, y: 32 },
                orientation: 0,
                hexSideLength: 0,
                staggerAxis: 0,
                staggerIndex: 0,
                originOffset: { x: 0, y: 0 },
                tileset: 0,
                tilesetColumns: 1,
                renderLayer: 0,
                tintColor: { r: 1, g: 1, b: 1, a: 1 },
                opacity: 1,
                parallaxFactor: { x: 1, y: 1 },
                visible: true,
                lit: false,
                material: 0,
                castShadows: false,
            });
        });
    });
});

describe('image-collection tilesets fold into a grid atlas', () => {
    const tilePixels = (r: number, w = 2, h = 2): Uint8Array => {
        const px = new Uint8Array(w * h * 4);
        for (let i = 0; i < w * h; i++) { px[i * 4] = r; px[i * 4 + 3] = 255; }
        return px;
    };

    it('parseTmjJson carries collection tiles (sparse ids, no top-level image)', () => {
        const map = parseTmjJson({
            width: 1, height: 1, tilewidth: 2, tileheight: 2,
            tilesets: [{
                firstgid: 1, name: 'props', columns: 0, tilecount: 2,
                tiles: [
                    { id: 0, image: 'rock.png', imagewidth: 2, imageheight: 2 },
                    { id: 3, image: 'bush.png', imagewidth: 2, imageheight: 2 }, // sparse
                ],
            }],
            layers: [{ type: 'tilelayer', width: 1, height: 1, data: [1] }],
        })!;
        expect(map.tilesets[0].image).toBe('');
        expect(map.tilesets[0].collectionTiles).toEqual([
            { id: 0, image: 'rock.png', width: 2, height: 2 },
            { id: 3, image: 'bush.png', width: 2, height: 2 },
        ]);
    });

    it('external .tsj collection tiles get their images rewritten map-relative', async () => {
        const map = await parseTmjWithExternals({
            width: 1, height: 1, tilewidth: 2, tileheight: 2,
            tilesets: [{ firstgid: 1, source: 'tilesets/props.tsj' }],
            layers: [{ type: 'tilelayer', width: 1, height: 1, data: [1] }],
        }, async () => JSON.stringify({
            name: 'props', columns: 0, tilecount: 1,
            tiles: [{ id: 0, image: '../textures/rock.png', imagewidth: 2, imageheight: 2 }],
        }))!;
        expect(map!.tilesets[0].collectionTiles![0].image).toBe('textures/rock.png');
    });

    it('packCollectionGrid packs by local id with transparent holes', () => {
        const grid = packCollectionGrid([
            { id: 0, pixels: tilePixels(10) },
            { id: 3, pixels: tilePixels(30) }, // ids 1-2 deleted in Tiled
        ], 2, 2);
        expect({ columns: grid.columns, rows: grid.rows }).toEqual({ columns: 2, rows: 2 });
        expect({ width: grid.width, height: grid.height }).toEqual({ width: 4, height: 4 });
        expect(grid.pixels[0]).toBe(10);                          // id 0 → cell (0,0)
        expect(grid.pixels[(2 * 4 + 2) * 4]).toBe(30);            // id 3 → cell (1,1)
        expect(grid.pixels[(0 * 4 + 2) * 4 + 3]).toBe(0);         // id 1 hole: transparent
    });

    it('loads indexed sibling images before legacy project paths and finds project-root tilesets', async () => {
        const loader = new TilemapAssetLoader();
        const readSource = vi.fn(async (ref: string) => {
            if (ref !== 'props.tsj') throw new Error('Unknown tileset: ' + ref);
            return JSON.stringify({
                name: 'Props', tiles: [{ id: 0, image: 'rock.png' }],
            });
        });
        const decodePixels = vi.fn(async () => ({ width: 2, height: 2, pixels: tilePixels(10) }));
        const acquireTexture = vi.fn(async () => ({ value: { handle: 14 } }));
        const indexed = new Set(['props.tsj', 'rock.png', 'wall.png', 'assets/maps/wall.png']);
        const ctx = {
            catalog: { getBuildPath: (ref: string) => ref },
            loadText: async () => JSON.stringify({
                width: 1, height: 1, tilewidth: 2, tileheight: 2, layers: [],
                tilesets: [
                    { firstgid: 1, name: 'Walls', image: 'wall.png', columns: 1, tilecount: 1 },
                    { firstgid: 2, source: 'props.tsj' },
                ],
            }),
            sourceAddressOf: (ref: string) => ref === 'stage/map.tmj' ? 'assets/maps/level.tmj' : ref,
            assetTypeOf: (ref: string) => indexed.has(ref) ? 'indexed' : undefined,
            readSource,
            acquireTexture,
            decodePixels,
            createOwnedTexture: async () => ({ value: { handle: 27 } }),
        } as unknown as LoadContext;
        const era = await loader.registry.prepare('stage/map.tmj', ctx);
        expect(readSource.mock.calls).toEqual([['props.tsj']]);
        expect(decodePixels.mock.calls).toEqual([['rock.png']]);
        expect(acquireTexture.mock.calls).toEqual([['assets/maps/wall.png', true, 'imported']]);
        expect((era.published as { source: LoadedTilemapSource }).source.tilesets.map(slot => slot.textureHandle)).toEqual([14, 27]);
    });

    it('the loader folds a collection into one uploaded grid tileset', async () => {
        const loader = new TilemapAssetLoader();
        const uploads: Array<{ width: number; height: number }> = [];
        const destroyed: number[] = [];
        const sources = new Map<string, string>([['maps/level.tmj', JSON.stringify({
            width: 1, height: 1, tilewidth: 2, tileheight: 2,
            tilesets: [{
                firstgid: 5, name: 'props', columns: 0, tilecount: 2,
                tiles: [
                    { id: 0, image: '../tiles/rock.png', imagewidth: 2, imageheight: 2 },
                    { id: 1, image: '../tiles/bush.png', imagewidth: 2, imageheight: 2 },
                ],
            }],
            layers: [{ type: 'tilelayer', name: 'ground', width: 1, height: 1, data: [5] }],
        })]]);
        const ctx = {
            catalog: { getBuildPath: (p: string) => p },
            loadText: async (p: string) => sources.get(p)!,
            readSource: async (p: string) => sources.get(p)!,
            decodePixels: async (p: string) => ({
                width: 2, height: 2, pixels: tilePixels(p.includes('rock') ? 10 : 30),
            }),
            createOwnedTexture: async (width: number, height: number) => {
                uploads.push({ width, height });
                return {
                    key: 'composed:77', generation: 77, value: { handle: 77, width, height },
                    release: () => { destroyed.push(77); }, retain: () => null,
                };
            },
        } as unknown as LoadContext;

        const era = await loader.registry.prepare('maps/level.tmj', ctx);
        expect(uploads).toEqual([{ width: 4, height: 2 }]); // ONE folded 2x1 page
        const src = (era.published as { source: LoadedTilemapSource }).source;
        expect(src.tilesets[0]).toEqual({ textureHandle: 77, columns: 2, rows: 1, firstId: 5, tileCount: 2, margin: 0, spacing: 0,
            atlasSize: { width: 4, height: 2 } });
    });

    it('a collection tile off the map grid fails loud with the fix', async () => {
        const loader = new TilemapAssetLoader();
        const ctx = {
            catalog: { getBuildPath: (p: string) => p },
            readSource: async () => '{}',
            loadText: async () => JSON.stringify({
                width: 1, height: 1, tilewidth: 2, tileheight: 2,
                tilesets: [{
                    firstgid: 1, name: 'props', columns: 0, tilecount: 1,
                    tiles: [{ id: 0, image: 'big.png', imagewidth: 4, imageheight: 4 }],
                }],
                layers: [{ type: 'tilelayer', width: 1, height: 1, data: [1] }],
            }),
            decodePixels: async () => ({ width: 4, height: 4, pixels: new Uint8Array(64) }),
            createOwnedTexture: async () => ({
                key: 'composed:1', generation: 1, value: { handle: 1, width: 4, height: 4 },
                release: () => {}, retain: () => null,
            }),
        } as unknown as LoadContext;
        await expect(loader.registry.prepare('maps/level.tmj', ctx)).rejects.toThrow(/match the\s+grid/);
    });

    it('a provider without pixel plumbing fails loud, not silently white', async () => {
        const loader = new TilemapAssetLoader();
        const ctx = {
            catalog: { getBuildPath: (p: string) => p },
            readSource: async () => '{}',
            loadText: async () => JSON.stringify({
                width: 1, height: 1, tilewidth: 2, tileheight: 2,
                tilesets: [{
                    firstgid: 1, name: 'props', columns: 0, tilecount: 1,
                    tiles: [{ id: 0, image: 'rock.png', imagewidth: 2, imageheight: 2 }],
                }],
                layers: [{ type: 'tilelayer', width: 1, height: 1, data: [1] }],
            }),
        } as unknown as LoadContext;
        await expect(loader.registry.prepare('maps/level.tmj', ctx)).rejects.toThrow(/image collection/);
    });
});

describe('TilemapAssetLoader — .tmx fails loud with the fix', () => {
    it('a Tiled XML map errors with the JSON-export guidance, not a JSON syntax error', async () => {
        const loader = new TilemapAssetLoader();
        const ctx = {
            catalog: { getBuildPath: (p: string) => p },
            loadText: async () => '<?xml version="1.0" encoding="UTF-8"?>\n<map version="1.10"></map>',
        } as unknown as LoadContext;
        await expect(loader.registry.prepare('maps/level.tmx', ctx)).rejects.toThrow(/JSON map files \(\*\.tmj\)/);
    });
});

describe('parseTmjJson', () => {
    const encodedGids = (gids: number[]): string => {
        const bytes = Buffer.alloc(gids.length * 4);
        gids.forEach((gid, i) => bytes.writeUInt32LE(gid, i * 4));
        return bytes.toString('base64');
    };
    const encodedMap = (layer: Record<string, unknown>) => ({
        width: 2, height: 1, tilewidth: 16, tileheight: 16,
        layers: [{ type: 'group', layers: [{ type: 'tilelayer', name: 'Floor', encoding: 'base64', ...layer }] }],
    });

    it('reads uncompressed Base64 Tiled IDs and flags like numeric layer data', () => {
        const gids = [0, 0xa0000003];
        const encoded = parseTmjJson(encodedMap({ data: encodedGids(gids) }))!;
        const numeric = parseTmjJson(encodedMap({ data: gids, encoding: 'csv' }))!;
        expect(encoded.layers[0].tiles).toEqual(numeric.layers[0].tiles);
        expect(encoded.layers[0].tiles[1]).not.toBe(0);
    });

    it('keeps Base64 GIDs in their own chunks across the origin', () => {
        const gids = [0x40000002, 3];
        const make = (data: string | number[]) => parseTmjJson(encodedMap({
            chunks: [{ x: -1, y: 0, width: 2, height: 1, data }],
        }))!.layers[0].chunks;
        const chunks = make(encodedGids(gids));
        expect(chunks).toEqual(make(gids));
        expect(chunks.map(chunk => chunk.x)).toEqual([-1, 0]);
    });

    it('reports the layer or chunk when its encoded data is unsupported or truncated', () => {
        expect(() => parseTmjJson(encodedMap({ data: encodedGids([1, 2]), compression: 'zstd' })))
            .toThrow(/Floor.*zstd.*CSV/);
        expect(() => parseTmjJson(encodedMap({ chunks: [{ x: -1, y: 2, width: 2, height: 1, data: encodedGids([1]) }] })))
            .toThrow(/Floor.*-1, 2.*8 bytes/);
    });

    it.each([0x100000001, 1.5, '1', null])('rejects invalid numeric-layer values before interpreting their flags (%j)', gid => {
        expect(() => parseTmjJson(encodedMap({ data: [1, gid], encoding: 'csv' })))
            .toThrow(/Floor.*invalid GID.*32-bit/);
        expect(() => parseTmjJson(encodedMap({ encoding: 'csv', chunks: [{ x: -2, y: 0, width: 2, height: 1, data: [1, gid] }] })))
            .toThrow(/Floor.*-2, 0.*invalid GID.*32-bit/);
    });

    it('keeps signed 32-bit flip flags and legacy short arrays', () => {
        const signed = parseTmjJson(encodedMap({ data: [0x80000003 | 0], encoding: 'csv' }))!;
        const unsigned = parseTmjJson(encodedMap({ data: [0x80000003, 0], encoding: 'csv' }))!;
        expect(signed.layers[0].tiles).toEqual(unsigned.layers[0].tiles);
    });

    it('rejects noninteger layer and chunk geometry rather than changing the layout', () => {
        expect(() => parseTmjJson(encodedMap({ width: 1.5, data: [1] }))).toThrow(/Floor.*invalid layer dimensions/);
        expect(() => parseTmjJson(encodedMap({ chunks: [{ x: -1.5, y: 0, width: 1, height: 1, data: [1] }] })))
            .toThrow(/Floor.*-1.5, 0.*invalid chunk geometry/);
    });

    it.each([
        { x: -0x80000001, y: 0, width: 1, height: 1 },
        { x: 0x7fffffff, y: 0, width: 2, height: 1 },
        { x: 0, y: 0x80000000, width: 1, height: 1 },
        { x: 0, y: 0x7fffffff, width: 1, height: 2 },
    ])('rejects sparse tile coordinates that cannot cross engine bindings (%j)', extent => {
        expect(() => parseTmjJson(encodedMap({ chunks: [{ ...extent, data: [1] }] })))
            .toThrow(/Floor.*chunk.*outside the signed 32-bit tile coordinate range/);
    });

    it('reads only supplied cells of a legacy short chunk, keeping row strides and negative coordinates', () => {
        const supplied = [1, 0, 2, 3, 4];
        let reads = 0;
        const data = new Proxy(supplied, {
            get(target, key, receiver) {
                if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
                return Reflect.get(target, key, receiver);
            },
        });
        const sparse = (cells: number[], height: number) => parseTmjJson(encodedMap({
            chunks: [{ x: -2, y: -1, width: 4, height, data: cells }],
        }))!.layers[0].chunks;
        const chunks = sparse(data, 64);
        expect(chunks).toEqual(sparse([...supplied, 0, 0, 0], 2));
        expect(chunks.map(({ x, y }) => [x, y])).toEqual([[-1, -1], [0, -1], [-1, 0]]);
        expect(reads).toBe(supplied.length);
    });

    it.each(['csv', 'base64'])('rejects oversized tile-layer GIDs in %s before they alias lower tiles', encoding => {
        const dataOf = (gids: number[]) => encoding === 'base64' ? encodedGids(gids) : gids;
        const gid = 0x90002001; // horizontal flip, reserved hex bit, tile ID 8193
        expect(() => parseTmjJson(encodedMap({ encoding, data: dataOf([1, gid]) })))
            .toThrow(/Floor.*8193.*8191/);
        expect(() => parseTmjJson(encodedMap({ encoding, chunks: [{ x: -4, y: 2, width: 2, height: 1, data: dataOf([1, gid]) }] })))
            .toThrow(/Floor.*-4, 2.*8193.*8191/);

        const map = encodedMap({ encoding, data: dataOf([0, 0x90001fff]) });
        const parsed = parseTmjJson({ ...map, layers: [...map.layers, { type: 'objectgroup', name: 'Props', objects: [{ gid }] }] })!;
        expect(tileIdOf(parsed.layers[0].tiles[1])).toBe(8191);
        expect(tileFlagsOf(parsed.layers[0].tiles[1]).flipH).toBe(true);
        expect(parsed.objectGroups[0].objects[0].gid).toBe(gid);
    });
    it('should parse a valid tmj json', () => {
        const json = {
            width: 20,
            height: 15,
            tilewidth: 16,
            tileheight: 16,
            tilesets: [{
                firstgid: 1,
                name: 'terrain',
                image: 'terrain.png',
                tilewidth: 16,
                tileheight: 16,
                columns: 8,
                tilecount: 64,
            }],
            layers: [{
                type: 'tilelayer',
                name: 'Ground',
                width: 20,
                height: 15,
                visible: true,
                data: [0, 1, 2, 3],
            }],
        };

        const result = parseTmjJson(json);
        expect(result).not.toBeNull();
        expect(result!.width).toBe(20);
        expect(result!.height).toBe(15);
        expect(result!.tileWidth).toBe(16);
        expect(result!.tileHeight).toBe(16);
        expect(result!.layers).toHaveLength(1);
        expect(result!.layers[0].name).toBe('Ground');
        expect(result!.tilesets).toHaveLength(1);
        expect(result!.tilesets[0].name).toBe('terrain');
    });

    it('should return null for invalid json', () => {
        expect(parseTmjJson({})).toBeNull();
        expect(parseTmjJson({ width: 10, height: 0, tilewidth: 16, tileheight: 16 })).toBeNull();
    });

    it('should convert GIDs to local tile IDs', () => {
        const json = {
            width: 2, height: 1, tilewidth: 32, tileheight: 32,
            tilesets: [{ firstgid: 1, name: 'ts', image: 'ts.png', tilewidth: 32, tileheight: 32, columns: 4, tilecount: 16 }],
            layers: [{ type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true, data: [0, 3] }],
        };
        const result = parseTmjJson(json);
        expect(result!.layers[0].tiles[0]).toBe(0);
        expect(result!.layers[0].tiles[1]).toBe(3);
    });

    it('should keep global GIDs across multiple tilesets and expose firstGid', () => {
        const json = {
            width: 3, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [
                { firstgid: 1, name: 'a', image: 'a.png', tilewidth: 16, tileheight: 16, columns: 4, tilecount: 4 },
                { firstgid: 5, name: 'b', image: 'b.png', tilewidth: 16, tileheight: 16, columns: 4, tilecount: 4 },
            ],
            layers: [{ type: 'tilelayer', name: 'L', width: 3, height: 1, visible: true, data: [1, 5, 8] }],
        };
        const result = parseTmjJson(json)!;
        // Tiles keep the global GID (not collapsed to a per-tileset local id), so the
        // runtime tileset table can resolve which tileset each tile belongs to.
        expect(Array.from(result.layers[0].tiles)).toEqual([1, 5, 8]);
        expect(result.tilesets).toHaveLength(2);
        expect(result.tilesets[0].firstGid).toBe(1);
        expect(result.tilesets[1].firstGid).toBe(5);
    });

    it('should skip non-tilelayer layers', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            layers: [
                { type: 'objectgroup', name: 'Objects' },
                { type: 'tilelayer', name: 'Ground', width: 10, height: 10, visible: true, data: [] },
            ],
        };
        const result = parseTmjJson(json);
        expect(result!.layers).toHaveLength(1);
        expect(result!.layers[0].name).toBe('Ground');
    });
});

describe('resolveRelativePath', () => {
    it('keeps unresolved parents while composing the location of a map, external tileset and image', async () => {
        const data = await parseTmjWithExternals({
            width: 1, height: 1, tilewidth: 16, tileheight: 16, layers: [],
            tilesets: [{ firstgid: 1, source: '../sets/cave.tsj' }],
        }, async () => JSON.stringify({ name: 'Cave', tilewidth: 16, tileheight: 16,
            columns: 1, tilecount: 1, image: '../textures/stone.png', imagewidth: 16, imageheight: 16 }));
        expect(data!.tilesets[0].image).toBe('../textures/stone.png');
        expect(resolveRelativePath('/game/levels/maps/cave.tmj', data!.tilesets[0].image)).toBe('/game/levels/textures/stone.png');
    });

    it('should resolve relative path from base', () => {
        expect(resolveRelativePath('maps/level1.tmj', 'tileset.png')).toBe('maps/tileset.png');
    });

    it('should resolve parent directory references', () => {
        expect(resolveRelativePath('maps/level1.tmj', '../images/tileset.png')).toBe('images/tileset.png');
    });

    it('should handle base path without directory', () => {
        expect(resolveRelativePath('level1.tmj', 'tileset.png')).toBe('tileset.png');
    });

    it('should preserve a URL scheme+authority in the base (editor Play realm)', () => {
        // The "//" after the scheme must survive; otherwise the fetch breaks
        // ("estella://" collapsing to "estella:/" produced a 404 in play mode).
        expect(resolveRelativePath('estella://project/assets/maps/level.tmj', '../textures/tileset.png'))
            .toBe('estella://project/assets/textures/tileset.png');
        expect(resolveRelativePath('http://127.0.0.1:5173/assets/maps/level.tmj', '../textures/props.png'))
            .toBe('http://127.0.0.1:5173/assets/textures/props.png');
    });
});

describe('TilemapAPI', () => {
    const mockModule = {
        tilemap_initLayer: vi.fn(),
        tilemap_destroyLayer: vi.fn(),
        tilemap_setTile: vi.fn(),
        tilemap_getTile: vi.fn().mockReturnValue(5),
        tilemap_fillRect: vi.fn(),
        tilemap_setTiles: vi.fn(),
        tilemap_hasLayer: vi.fn().mockReturnValue(true),
        tilemap_submitLayer: vi.fn(),
        HEAPU8: new Uint8Array(1024),
        _malloc: vi.fn().mockReturnValue(256),
        _free: vi.fn(),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        shutdownTilemapAPI();
    });

    it('should not call wasm before init', () => {
        TilemapAPI.initLayer(1, 10, 8, 32, 32);
        expect(mockModule.tilemap_initLayer).not.toHaveBeenCalled();
    });

    it('should delegate initLayer to wasm', () => {
        initTilemapAPI(mockModule as any);
        TilemapAPI.initLayer(1, 10, 8, 32, 32);
        expect(mockModule.tilemap_initLayer).toHaveBeenCalledWith(1, 10, 8, 32, 32);
    });

    it('should delegate destroyLayer to wasm', () => {
        initTilemapAPI(mockModule as any);
        TilemapAPI.destroyLayer(1);
        expect(mockModule.tilemap_destroyLayer).toHaveBeenCalledWith(1);
    });

    it('should delegate setTile to wasm', () => {
        initTilemapAPI(mockModule as any);
        TilemapAPI.setTile(1, 3, 4, 42);
        expect(mockModule.tilemap_setTile).toHaveBeenCalledWith(1, 3, 4, 42);
    });

    it('should delegate getTile to wasm', () => {
        initTilemapAPI(mockModule as any);
        const result = TilemapAPI.getTile(1, 3, 4);
        expect(mockModule.tilemap_getTile).toHaveBeenCalledWith(1, 3, 4);
        expect(result).toBe(5);
    });

    it('should return 0 for getTile before init', () => {
        expect(TilemapAPI.getTile(1, 0, 0)).toBe(0);
    });

    it('should delegate fillRect to wasm', () => {
        initTilemapAPI(mockModule as any);
        TilemapAPI.fillRect(1, 2, 3, 5, 4, 7);
        expect(mockModule.tilemap_fillRect).toHaveBeenCalledWith(1, 2, 3, 5, 4, 7);
    });

    it('should delegate hasLayer to wasm', () => {
        initTilemapAPI(mockModule as any);
        const result = TilemapAPI.hasLayer(1);
        expect(mockModule.tilemap_hasLayer).toHaveBeenCalledWith(1);
        expect(result).toBe(true);
    });

    it('should return false for hasLayer before init', () => {
        expect(TilemapAPI.hasLayer(1)).toBe(false);
    });

    it('should be safe to call after shutdown', () => {
        initTilemapAPI(mockModule as any);
        shutdownTilemapAPI();
        TilemapAPI.initLayer(1, 10, 8, 32, 32);
        expect(mockModule.tilemap_initLayer).not.toHaveBeenCalled();
    });
});

it('ignores Tiled atlas metadata and animation frames outside the declared range', () => {
    const map = parseTmjJson({ width: 1, height: 1, tilewidth: 16, tileheight: 16, tilesets: [{
        firstgid: 5, image: 'atlas.png', columns: 4, tilecount: 2,
        tiles: [
            { id: 0, animation: [{ tileid: 1, duration: 100 }, { tileid: 2, duration: 200 }] },
            { id: 2, properties: [{ name: 'collision', value: true }] },
        ],
    }] })!;
    expect([...map.tileAnimations!]).toEqual([[5, [{ tileId: 6, duration: 100 }]]]);
    expect(map.collisionTileIds).toEqual([]);
    expect(map.tileProperties?.size).toBe(0);
});

it('keeps sparse collection metadata only on IDs that still have an image', () => {
    const map = parseTmjJson({ width: 1, height: 1, tilewidth: 16, tileheight: 16, tilesets: [{
        firstgid: 5, columns: 0, tilecount: 2,
        tiles: [
            { id: 8, image: 'stone.png', animation: [{ tileid: 9, duration: 100 }, { tileid: 10, duration: 200 }] },
            { id: 9, properties: [{ name: 'collision', value: true }] },
            { id: 10, image: 'bush.png', properties: [{ name: 'collision', value: true }] },
        ],
    }] })!;
    expect([...map.tileAnimations!]).toEqual([[13, [{ tileId: 15, duration: 200 }]]]);
    expect(map.collisionTileIds).toEqual([15]);
    expect([...map.tileProperties!.keys()]).toEqual([15]);
});

describe('loadTiledMap', () => {
    function createMockWorld(): World {
        let nextId = 1;
        const components = new Map<number, Map<string, any>>();

        return {
            spawn: vi.fn(() => {
                const id = nextId++ as Entity;
                components.set(id, new Map());
                return id;
            }),
            insert: vi.fn((entity: Entity, comp: any, data: any) => {
                const map = components.get(entity)!;
                map.set(comp._name, data);
            }),
            setParent: vi.fn(),
            getEntitiesWithComponents: vi.fn((types: { _name: string }[]) => [...components]
                .filter(([, values]) => types.every(type => values.has(type._name))).map(([id]) => id)),
            get: vi.fn((entity: Entity, comp: any) => {
                return components.get(entity)?.get(comp._name) ?? null;
            }),
        } as unknown as World;
    }

    const defaultLayerProps = {
        opacity: 1,
        tintColor: { r: 1, g: 1, b: 1, a: 1 },
        parallaxX: 1,
        parallaxY: 1,
    };

    const sampleMapData: TiledMapData = {
        width: 20,
        height: 15,
        tileWidth: 16,
        tileHeight: 16,
        layers: [
            {
                name: 'Ground',
                width: 20,
                height: 15,
                visible: true,
                tiles: new Uint16Array([1, 2, 3, 0, 0]),
                ...defaultLayerProps,
            },
            {
                name: 'Objects',
                width: 20,
                height: 15,
                visible: true,
                tiles: new Uint16Array([0, 0, 5, 6, 7]),
                ...defaultLayerProps,
            },
        ],
        tilesets: [
            {
                name: 'terrain',
                image: 'terrain.png',
                tileWidth: 16,
                tileHeight: 16,
                columns: 8,
                tileCount: 64,
            },
        ],
        objectGroups: [],
        collisionTileIds: [],
    };

    it('should create one entity per visible layer', () => {
        const world = createMockWorld();
        const textureHandles = new Map([['terrain.png', 42]]);

        const entities = loadTiledMap(world, sampleMapData, textureHandles);

        expect(entities).toHaveLength(2);
        expect(world.spawn).toHaveBeenCalledTimes(2);
    });

    it('uploads all atlas ranges, including a missing image between two loaded atlases', () => {
        const world = createMockWorld();
        const map = parseTmjJson({ width: 3, height: 1, tilewidth: 16, tileheight: 16,
            layers: [{ type: 'tilelayer', data: [1, 5, 10] }],
            tilesets: [
                { firstgid: 1, image: 'first.png', columns: 4, tilecount: 4, margin: 2, spacing: 3 },
                { firstgid: 5, image: 'missing.png', columns: 2, tilecount: 4 },
                { firstgid: 10, image: 'last.png', columns: 3, tilecount: 6, margin: 1, spacing: 5 },
            ],
        })!;
        const heap = new Uint8Array(128);
        const setTilesets = vi.fn((_entity: number, ptr: number, slots: number) =>
            [...new Uint32Array(heap.buffer, ptr, slots * 6)]);
        initTilemapAPI({ HEAPU8: heap, _malloc: () => 8, _free: vi.fn(),
            tilemap_initLayer: vi.fn(), tilemap_setTiles: vi.fn(), tilemap_setTilesets: setTilesets,
            tilemap_setOriginEntity: vi.fn(), tilemap_setGridType: vi.fn(), tilemap_setHexParams: vi.fn() }, world, world);
        try {
            const [entity] = loadTiledMap(world, map, new Map([['first.png', 42], ['last.png', 84]]));
            expect(setTilesets).toHaveBeenCalledWith(entity, 8, 3);
            expect(setTilesets).toHaveReturnedWith([0x40001, 42, 4, 2, 3, 0, 0x40005, 0, 2, 0, 0, 0, 0x6000a, 84, 3, 1, 5, 0]);
        } finally {
            shutdownTilemapAPI(world);
        }
    });

    it('installs the declared range for a single unpadded Tiled atlas', () => {
        const world = createMockWorld();
        const map = parseTmjJson({ width: 2, height: 1, tilewidth: 16, tileheight: 16,
            layers: [{ type: 'tilelayer', data: [2, 3] }],
            tilesets: [{ firstgid: 1, image: 'atlas.png', columns: 4, tilecount: 2 }],
        })!;
        const heap = new Uint8Array(64);
        const setTilesets = vi.fn((_entity: number, ptr: number, count: number) =>
            [...new Uint32Array(heap.buffer, ptr, count * 6)]);
        initTilemapAPI({ HEAPU8: heap, _malloc: () => 8, _free: vi.fn(),
            tilemap_initLayer: vi.fn(), tilemap_setTiles: vi.fn(), tilemap_setTilesets: setTilesets,
            tilemap_setOriginEntity: vi.fn(), tilemap_setGridType: vi.fn(), tilemap_setHexParams: vi.fn() }, world, world);
        try {
            loadTiledMap(world, map, new Map([['atlas.png', 42]]));
            expect(setTilesets).toHaveReturnedWith([0x80020001, 42, 4, 0, 0, 0]);
        } finally {
            shutdownTilemapAPI(world);
        }
    });

    it('omits unreachable ranges before they can wrap in the native tileset table', () => {
        const heap = new Uint8Array(64);
        const bindSlots = vi.fn((_entity: number, ptr: number, count: number) =>
            [...new Uint32Array(heap.buffer, ptr, count * 6)]);
        const api = createTilemapAPI({ HEAPU8: heap, _malloc: () => 8, _free: vi.fn(), tilemap_setTilesets: bindSlots });
        api.setTilesets(1, [
            { firstId: TILE_ID_MASK, textureHandle: 42, columns: 1 },
            { firstId: TILE_ID_MASK + 1, textureHandle: 84, columns: 1 },
            { firstId: 65537, textureHandle: 99, columns: 1 },
        ]);
        expect(bindSlots).toHaveReturnedWith([TILE_ID_MASK, 42, 1, 0, 0, 0]);
    });

    it('packs a known slot count while preserving the base ID and six-word stride', () => {
        const heap = new Uint8Array(128);
        const bindSlots = vi.fn((_entity: number, ptr: number, count: number) =>
            [...new Uint32Array(heap.buffer, ptr, count * 6)]);
        const api = createTilemapAPI({ HEAPU8: heap, _malloc: () => 8, _free: vi.fn(), tilemap_setTilesets: bindSlots });
        api.setTilesets(1, [
            { firstId: 1, tileCount: 2, textureHandle: 42, columns: 4 },
            { firstId: 5, textureHandle: 84, columns: 1 },
            { firstId: TILE_ID_MASK, tileCount: 65536, textureHandle: 99, columns: 4 },
        ]);
        expect(bindSlots).toHaveReturnedWith([0x20001, 42, 4, 0, 0, 0, 5, 84, 1, 0, 0, 0, 0x10000 + TILE_ID_MASK, 99, 4, 0, 0, 0]);
    });

    it('initializes an empty Tiled layer with the sparse tile store', () => {
        const world = createMockWorld();
        const sparse = vi.fn(), bounded = vi.fn();
        const layer = { type: 'tilelayer', name: 'Empty', width: 0, height: 0, chunks: [] };
        const map = parseTmjJson({ infinite: true, width: 40, height: 30, tilewidth: 16, tileheight: 24, layers: [layer] });
        expect(map?.layers[0]).toMatchObject({ name: 'Empty', infinite: true, width: 0, height: 0, chunks: [] });
        expect(map?.layers[0]?.tiles).toHaveLength(0);
        initTilemapAPI({ tilemap_initLayer: bounded, tilemap_initInfiniteLayer: sparse,
            tilemap_setOriginEntity: vi.fn(), tilemap_setGridType: vi.fn(), tilemap_setHexParams: vi.fn() }, world, world);
        try {
            const [entity] = loadTiledMap(world, map!, new Map());
            expect(sparse).toHaveBeenCalledWith(entity, 16, 24);
            expect(bounded).not.toHaveBeenCalled();
        } finally {
            shutdownTilemapAPI(world);
        }
    });

    it.each([false, true])('applies inherited offsets to drawing and tile collision (infinite=%s)', infinite => {
        const world = createMockWorld();
        const layer = infinite ? { chunks: [{ x: 0, y: 0, width: 1, height: 1, data: [1] }] } : { data: [1] };
        const map = parseTmjJson({ width: 1, height: 1, tilewidth: 16, tileheight: 12, layers: [{
            type: 'group', offsetx: 21, offsety: 9,
            layers: [{ type: 'tilelayer', offsetx: 2, offsety: -3, ...layer }],
        }] })!;
        const [render, collider] = loadTiledMap(world, map, new Map(), { collisionTileIds: [1] });
        expect(world.get(render, TilemapLayer).originOffset).toEqual({ x: 23, y: -6 });
        expect(world.get(collider, Transform).position).toEqual({ x: 31, y: -12, z: 0 });
        expect(world.get(collider, BoxCollider2D).halfExtents).toEqual({ x: 0.08, y: 0.06 });
    });

    it.each([false, true])('uses Canvas units for object, box tile and shaped tile collision (infinite=%s)', infinite => {
        const world = createMockWorld();
        world.insert(world.spawn(), Canvas, { pixelsPerUnit: Infinity });
        world.insert(world.spawn(), Canvas, { pixelsPerUnit: 20 });
        const cells = infinite ? { chunks: [{ x: 0, y: 0, width: 2, height: 1, data: [1, 2] }] } : { data: [1, 2] };
        const map = parseTmjJson({ width: 2, height: 1, tilewidth: 16, tileheight: 16, infinite, tilesets: [{
            firstgid: 1, name: 'Ground', image: 'ground.png', tilewidth: 16, tileheight: 16, tilecount: 2, columns: 2,
            tiles: [
                { id: 0, properties: [{ name: 'collision', value: true }] },
                { id: 1, objectgroup: { objects: [{ x: 0, y: 0, width: 16, height: 16, ellipse: true }] } },
            ],
        }], layers: [
            { type: 'tilelayer', offsetx: 4, offsety: 2, ...cells },
            { type: 'objectgroup', name: 'Collision', objects: [{ x: 60, y: 40, width: 20, height: 10 }] },
        ] })!;

        const [, object, box, circle] = loadTiledMap(world, map, new Map());
        expect(world.get(object!, BoxCollider2D).halfExtents).toEqual({ x: 0.5, y: 0.25 });
        expect(world.get(box!, BoxCollider2D).halfExtents).toEqual({ x: 0.4, y: 0.4 });
        expect(world.get(circle!, CircleCollider2D).radius).toBe(0.4);
        expect(world.get(object!, Transform).position).toEqual({ x: 70, y: -45, z: 0 });
        expect(world.get(box!, Transform).position).toEqual({ x: 12, y: -10, z: 0 });
    });

    it('should skip invisible layers', () => {
        const world = createMockWorld();
        const textureHandles = new Map([['terrain.png', 42]]);
        const mapData: TiledMapData = {
            ...sampleMapData,
            layers: [
                { ...sampleMapData.layers[0], visible: false },
                sampleMapData.layers[1],
            ],
        };

        const entities = loadTiledMap(world, mapData, textureHandles);

        expect(entities).toHaveLength(1);
    });

    it('should insert TilemapLayer with correct texture handle and columns', () => {
        const world = createMockWorld();
        const textureHandles = new Map([['terrain.png', 42]]);

        loadTiledMap(world, sampleMapData, textureHandles);

        const insertCalls = (world.insert as any).mock.calls;
        const layerInserts = insertCalls.filter((c: any) => c[1]._name === 'TilemapLayer');
        expect(layerInserts).toHaveLength(2);

        expect(layerInserts[0][2].tileset).toBe(42);
        expect(layerInserts[0][2].tilesetColumns).toBe(8);
        expect(layerInserts[0][2].cellSize).toEqual({ x: 16, y: 16 });
        expect(layerInserts[0][2].renderLayer).toBe(0);
    });

    it('should assign incremental layer sort order', () => {
        const world = createMockWorld();
        const textureHandles = new Map([['terrain.png', 42]]);

        loadTiledMap(world, sampleMapData, textureHandles);

        const insertCalls = (world.insert as any).mock.calls;
        const layerInserts = insertCalls.filter((c: any) => c[1]._name === 'TilemapLayer');
        expect(layerInserts[0][2].renderLayer).toBe(0);
        expect(layerInserts[1][2].renderLayer).toBe(1);
    });

    it('should use texture handle 0 when tileset image is not in textureHandles', () => {
        const world = createMockWorld();
        const textureHandles = new Map<string, number>();

        loadTiledMap(world, sampleMapData, textureHandles);

        const insertCalls = (world.insert as any).mock.calls;
        const layerInsert = insertCalls.find((c: any) => c[1]._name === 'TilemapLayer');
        expect(layerInsert[2].tileset).toBe(0);
    });

    it('should return empty array for map with no layers', () => {
        const world = createMockWorld();
        const textureHandles = new Map([['terrain.png', 42]]);
        const emptyMap: TiledMapData = { ...sampleMapData, layers: [] };

        const entities = loadTiledMap(world, emptyMap, textureHandles);

        expect(entities).toHaveLength(0);
        expect(world.spawn).not.toHaveBeenCalled();
    });

    it('should pass tint/opacity/parallax from layer data to TilemapLayer component', () => {
        const world = createMockWorld();
        const textureHandles = new Map([['terrain.png', 42]]);
        const mapData: TiledMapData = {
            ...sampleMapData,
            layers: [{
                name: 'Tinted',
                width: 2, height: 1, visible: true,
                tiles: new Uint16Array([1, 2]),
                opacity: 0.5,
                tintColor: { r: 1, g: 0.5, b: 0, a: 0.8 },
                parallaxX: 0.5,
                parallaxY: 0.75,
            }],
        };

        loadTiledMap(world, mapData, textureHandles);

        const insertCalls = (world.insert as any).mock.calls;
        const layerInsert = insertCalls.find((c: any) => c[1]._name === 'TilemapLayer');
        expect(layerInsert[2].opacity).toBe(0.5);
        expect(layerInsert[2].tintColor).toEqual({ r: 1, g: 0.5, b: 0, a: 0.8 });
        expect(layerInsert[2].parallaxFactor).toEqual({ x: 0.5, y: 0.75 });
        expect(layerInsert[2].visible).toBe(true);
    });
});

describe('parseTmjJson — Phase A: layer render properties', () => {
    it('should parse layer opacity', () => {
        const json = {
            width: 2, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [{ firstgid: 1, name: 'ts', image: 'ts.png', tilewidth: 16, tileheight: 16, columns: 4, tilecount: 16 }],
            layers: [{ type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true, opacity: 0.6, data: [1, 2] }],
        };
        const result = parseTmjJson(json);
        expect(result!.layers[0].opacity).toBeCloseTo(0.6);
    });

    it('should default opacity to 1 when missing', () => {
        const json = {
            width: 2, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [{ firstgid: 1, name: 'ts', image: 'ts.png', tilewidth: 16, tileheight: 16, columns: 4, tilecount: 16 }],
            layers: [{ type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true, data: [1, 2] }],
        };
        const result = parseTmjJson(json);
        expect(result!.layers[0].opacity).toBe(1);
    });

    it('should parse layer tintcolor hex string', () => {
        const json = {
            width: 2, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [],
            layers: [{
                type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true,
                data: [0, 0],
                tintcolor: '#ff0000',
            }],
        };
        const result = parseTmjJson(json);
        expect(result!.layers[0].tintColor.r).toBeCloseTo(1);
        expect(result!.layers[0].tintColor.g).toBeCloseTo(0);
        expect(result!.layers[0].tintColor.b).toBeCloseTo(0);
    });

    it('should parse layer tintcolor with alpha (#AARRGGBB)', () => {
        const json = {
            width: 2, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [],
            layers: [{
                type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true,
                data: [0, 0],
                tintcolor: '#80ff8000',
            }],
        };
        const result = parseTmjJson(json);
        expect(result!.layers[0].tintColor.a).toBeCloseTo(128 / 255);
        expect(result!.layers[0].tintColor.r).toBeCloseTo(1);
        expect(result!.layers[0].tintColor.g).toBeCloseTo(128 / 255);
        expect(result!.layers[0].tintColor.b).toBeCloseTo(0);
    });

    it('should default tintColor to white when missing', () => {
        const json = {
            width: 2, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [],
            layers: [{ type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true, data: [0, 0] }],
        };
        const result = parseTmjJson(json);
        expect(result!.layers[0].tintColor).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    });

    it('should parse parallax factors', () => {
        const json = {
            width: 2, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [],
            layers: [{
                type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true,
                data: [0, 0],
                parallaxx: 0.5,
                parallaxy: 0.8,
            }],
        };
        const result = parseTmjJson(json);
        expect(result!.layers[0].parallaxX).toBeCloseTo(0.5);
        expect(result!.layers[0].parallaxY).toBeCloseTo(0.8);
    });

    it('should default parallax to 1 when missing', () => {
        const json = {
            width: 2, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [],
            layers: [{ type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true, data: [0, 0] }],
        };
        const result = parseTmjJson(json);
        expect(result!.layers[0].parallaxX).toBe(1);
        expect(result!.layers[0].parallaxY).toBe(1);
    });
});

describe('parseTmjJson — Phase B: objectgroup parsing', () => {
    it('should parse objectgroup layers into objectGroups', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [
                {
                    type: 'objectgroup',
                    name: 'Collisions',
                    objects: [
                        { x: 64, y: 128, width: 32, height: 32, rotation: 0 },
                        { x: 0, y: 0, width: 64, height: 16, rotation: 45 },
                    ],
                },
            ],
        };
        const result = parseTmjJson(json);
        expect(result!.objectGroups).toHaveLength(1);
        expect(result!.objectGroups[0].name).toBe('Collisions');
        expect(result!.objectGroups[0].objects).toHaveLength(2);
    });

    it('should carry the gid of a tile (GID) object', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup',
                name: 'Decor',
                objects: [
                    { id: 1, x: 96, y: 128, width: 32, height: 32, gid: 5, rotation: 0 },
                    { id: 2, x: 0, y: 0, width: 32, height: 32, rotation: 0 },  // shape object, no gid
                ],
            }],
        };
        const result = parseTmjJson(json)!;
        expect(result.objectGroups[0].objects[0].gid).toBe(5);
        expect(result.objectGroups[0].objects[1].gid).toBeUndefined();
    });

    it('resolveTilesetModel: multiple tilesets get non-overlapping firstId ranges from texture height', () => {
        const mk = (columns: number, tileH: number): TilesetAsset => ({
            version: '1', texture: '', tileWidth: tileH, tileHeight: tileH,
            columns, margin: 0, spacing: 0, tiles: {},
        });
        // A: 4 cols, 64px tall / 16px tiles → 4 rows → 16 tiles → firstId 1, then +16.
        // B: 2 cols, 32px tall / 16px tiles → 2 rows → 4 tiles → firstId 17.
        const model = resolveTilesetModel([
            { asset: mk(4, 16), textureHandle: 1, textureHeight: 64 },
            { asset: mk(2, 16), textureHandle: 2, textureHeight: 32 },
        ]);
        expect(model.slots.map((s) => s.firstId)).toEqual([1, 17]); // pre-fix: [1, 2] (collision)
    });

    it('decodeTiledGid splits the global id + H/V/D flip flags', () => {
        expect(decodeTiledGid(5)).toEqual({ globalId: 5, flipH: false, flipV: false, flipD: false });
        // Tiled packs flips in the high bits: H=0x80000000, V=0x40000000, D=0x20000000.
        const flipped = 5 | 0x80000000 | 0x40000000;
        expect(decodeTiledGid(flipped)).toEqual({ globalId: 5, flipH: true, flipV: true, flipD: false });
        expect(decodeTiledGid(0xf0000005)).toEqual({ globalId: 5, flipH: true, flipV: true, flipD: true });
        // A large global id (multi-tileset) survives — not truncated to 13 bits.
        expect(decodeTiledGid(9000).globalId).toBe(9000);
    });

    it('should detect ellipse objects', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup',
                name: 'Shapes',
                objects: [
                    { x: 10, y: 20, width: 30, height: 30, ellipse: true, rotation: 0 },
                ],
            }],
        };
        const result = parseTmjJson(json);
        expect(result!.objectGroups[0].objects[0].shape).toBe('ellipse');
    });

    it('should detect point objects', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup',
                name: 'Points',
                objects: [
                    { x: 10, y: 20, width: 0, height: 0, point: true, rotation: 0 },
                ],
            }],
        };
        const result = parseTmjJson(json);
        expect(result!.objectGroups[0].objects[0].shape).toBe('point');
    });

    it('should detect polygon objects with vertices', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup',
                name: 'Polys',
                objects: [{
                    x: 0, y: 0, width: 0, height: 0, rotation: 0,
                    polygon: [{ x: 0, y: 0 }, { x: 32, y: 0 }, { x: 16, y: 32 }],
                }],
            }],
        };
        const result = parseTmjJson(json);
        const obj = result!.objectGroups[0].objects[0];
        expect(obj.shape).toBe('polygon');
        expect(obj.vertices).toEqual([0, 0, 32, 0, 16, 32]);
    });

    it('should extract object custom properties', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup',
                name: 'G',
                objects: [{
                    x: 0, y: 0, width: 32, height: 32, rotation: 0,
                    properties: [
                        { name: 'friction', value: 0.5 },
                        { name: 'oneway', value: true },
                    ],
                }],
            }],
        };
        const result = parseTmjJson(json);
        const props = result!.objectGroups[0].objects[0].properties;
        expect(props.get('friction')).toBe(0.5);
        expect(props.get('oneway')).toBe(true);
    });

    it('should default rect shape for plain objects', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup',
                name: 'G',
                objects: [{ x: 0, y: 0, width: 32, height: 64, rotation: 0 }],
            }],
        };
        const result = parseTmjJson(json);
        expect(result!.objectGroups[0].objects[0].shape).toBe('rect');
    });

    it('should still parse tilelayers alongside objectgroups', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [{ firstgid: 1, name: 'ts', image: 'ts.png', tilewidth: 32, tileheight: 32, columns: 4, tilecount: 16 }],
            layers: [
                { type: 'tilelayer', name: 'Ground', width: 10, height: 10, visible: true, data: [] },
                { type: 'objectgroup', name: 'Collision', objects: [{ x: 0, y: 0, width: 32, height: 32, rotation: 0 }] },
            ],
        };
        const result = parseTmjJson(json);
        expect(result!.layers).toHaveLength(1);
        expect(result!.objectGroups).toHaveLength(1);
    });

    it('should parse object identity (id/name/type) and visibility', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup',
                name: 'Spawns',
                objects: [
                    { id: 7, name: 'player-start', type: 'SpawnPoint', x: 10, y: 20, width: 0, height: 0, point: true, rotation: 0 },
                    { id: 8, name: 'hidden', x: 0, y: 0, width: 8, height: 8, rotation: 0, visible: false },
                ],
            }],
        };
        const result = parseTmjJson(json);
        const [a, b] = result!.objectGroups[0].objects;
        expect(a.id).toBe(7);
        expect(a.name).toBe('player-start');
        expect(a.type).toBe('SpawnPoint');
        expect(a.visible).toBe(true);
        expect(b.visible).toBe(false);
    });

    it('should read the Tiled 1.9 class field as type', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup', name: 'G',
                objects: [{ id: 1, class: 'Enemy', x: 0, y: 0, width: 8, height: 8, rotation: 0 }],
            }],
        };
        const result = parseTmjJson(json);
        expect(result!.objectGroups[0].objects[0].type).toBe('Enemy');
    });

    it('should distinguish polylines from polygons', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup', name: 'Terrain',
                objects: [{
                    id: 1, x: 0, y: 64, width: 0, height: 0, rotation: 0,
                    polyline: [{ x: 0, y: 0 }, { x: 32, y: -16 }, { x: 64, y: 0 }, { x: 96, y: 8 }],
                }],
            }],
        };
        const result = parseTmjJson(json);
        const obj = result!.objectGroups[0].objects[0];
        expect(obj.shape).toBe('polyline');
        expect(obj.vertices).toEqual([0, 0, 32, -16, 64, 0, 96, 8]);
    });

    it('should parse group-level properties and visibility', () => {
        const json = {
            width: 10, height: 10, tilewidth: 32, tileheight: 32,
            tilesets: [],
            layers: [{
                type: 'objectgroup', name: 'Walls', visible: false,
                properties: [{ name: 'collision', type: 'bool', value: true }],
                objects: [{ id: 1, x: 0, y: 0, width: 32, height: 32, rotation: 0 }],
            }],
        };
        const result = parseTmjJson(json);
        const group = result!.objectGroups[0];
        expect(group.visible).toBe(false);
        expect(group.properties.get('collision')).toBe(true);
    });
});

describe('parseTmjJson — group layers, infinite chunks, external tilesets', () => {
    it('flattens Tiled group layers (tile + object layers inside groups surface)', () => {
        const json = {
            width: 4, height: 4, tilewidth: 16, tileheight: 16,
            tilesets: [],
            layers: [{
                type: 'group', name: 'World',
                layers: [
                    { type: 'tilelayer', name: 'Ground', width: 4, height: 4, data: [1, 0, 0, 0] },
                    {
                        type: 'group', name: 'Inner',
                        layers: [{ type: 'objectgroup', name: 'Collision', objects: [{ id: 1, x: 0, y: 0, width: 16, height: 16, rotation: 0 }] }],
                    },
                ],
            }],
        };
        const result = parseTmjJson(json)!;
        expect(result.layers.map((l) => l.name)).toEqual(['Ground']);
        expect(result.objectGroups.map((g) => g.name)).toEqual(['Collision']);
    });

    it('re-chunks infinite layers into engine chunk indices (16x16, floor for negatives)', () => {
        const chunkData = (fill: Array<[number, number]>): number[] => {
            const d = new Array(256).fill(0);
            for (const [i, gid] of fill) d[i] = gid;
            return d;
        };
        const json = {
            width: 4, height: 4, tilewidth: 16, tileheight: 16, infinite: true,
            tilesets: [],
            layers: [{
                type: 'tilelayer', name: 'Ground',
                chunks: [
                    { x: 16, y: 0, width: 16, height: 16, data: chunkData([[0, 5]]) },
                    { x: -16, y: -16, width: 16, height: 16, data: chunkData([[255, 7]]) },
                ],
            }],
        };
        const result = parseTmjJson(json)!;
        const layer = result.layers[0];
        expect(layer.infinite).toBe(true);
        expect(layer.tiles.length).toBe(0);
        const byKey = new Map(layer.chunks.map((c) => [`${c.x},${c.y}`, c]));
        expect(byKey.get('1,0')!.tiles[0]).toBe(5);
        expect(byKey.get('-1,-1')!.tiles[255]).toBe(7);
    });

    it('splits chunk data that straddles engine chunk boundaries', () => {
        // A 16-wide Tiled chunk anchored at tile x=8 spans engine chunks 0 and 1.
        const data = new Array(256).fill(0);
        data[0] = 3;   // tile (8, 0)  -> engine chunk 0, local (8, 0)
        data[8] = 4;   // tile (16, 0) -> engine chunk 1, local (0, 0)
        const json = {
            width: 4, height: 4, tilewidth: 16, tileheight: 16, infinite: true,
            tilesets: [],
            layers: [{ type: 'tilelayer', name: 'G', chunks: [{ x: 8, y: 0, width: 16, height: 16, data }] }],
        };
        const layer = parseTmjJson(json)!.layers[0];
        const byKey = new Map(layer.chunks.map((c) => [`${c.x},${c.y}`, c]));
        expect(byKey.get('0,0')!.tiles[8]).toBe(3);
        expect(byKey.get('1,0')!.tiles[0]).toBe(4);
    });

    it('converts chunk GIDs (flip flags become engine flags)', () => {
        const data = new Array(256).fill(0);
        data[0] = (5 | 0x80000000) >>> 0; // gid 5, horizontally flipped
        const json = {
            width: 4, height: 4, tilewidth: 16, tileheight: 16, infinite: true,
            tilesets: [],
            layers: [{ type: 'tilelayer', name: 'G', chunks: [{ x: 0, y: 0, width: 16, height: 16, data }] }],
        };
        const layer = parseTmjJson(json)!.layers[0];
        expect(layer.chunks[0].tiles[0]).toBe(5 | 0x2000);
    });

    it('keeps row-major chunk order and only overwrites nonempty cells in overlapping Tiled chunks', () => {
        const data = new Array(60).fill(0);
        for (const [index, gid] of [[5, 1], [19, 2], [20, 3], [22, 4], [39, 5]]) data[index] = gid;
        const map = parseTmjJson({ width: 1, height: 1, tilewidth: 16, tileheight: 16, infinite: true,
            layers: [{ type: 'tilelayer', chunks: [
                { x: -2, y: -1, width: 20, height: 3, data },
                { x: -2, y: 0, width: 4, height: 1, data: [0, 0x80000006, 0, 7] },
                { x: 48, y: 0, width: 2, height: 1, data: [0, 0] },
            ] }],
        })!;
        const chunks = map.layers[0].chunks;
        expect(chunks.map(({ x, y }) => [x, y])).toEqual([[0, -1], [1, -1], [-1, 0], [0, 0], [1, 0]]);
        expect(chunks[0].tiles[15 * 16 + 3]).toBe(1);
        expect(chunks[1].tiles[15 * 16 + 1]).toBe(2);
        expect([...chunks[2].tiles.slice(14, 16)]).toEqual([3, 6 | 0x2000]);
        expect([...chunks[3].tiles.slice(0, 2)]).toEqual([4, 7]);
        expect(chunks[4].tiles[1]).toBe(5);
    });

    it('parseTmjWithExternals merges external .tsj tilesets (map-relative image, animations, collision)', async () => {
        const tsj = {
            name: 'terrain', image: '../textures/terrain.png',
            tilewidth: 16, tileheight: 16, columns: 8, tilecount: 64,
            tiles: [
                { id: 2, properties: [{ name: 'collision', value: true }] },
                { id: 3, animation: [{ tileid: 3, duration: 100 }, { tileid: 4, duration: 150 }] },
            ],
        };
        const resolver = vi.fn(async (source: string) => {
            expect(source).toBe('tilesets/terrain.tsj');
            return '\uFEFF' + JSON.stringify(tsj);
        });
        const json = {
            width: 4, height: 4, tilewidth: 16, tileheight: 16,
            tilesets: [{ firstgid: 1, source: 'tilesets/terrain.tsj' }],
            layers: [{ type: 'tilelayer', name: 'G', width: 4, height: 4, data: [3, 0, 0, 0] }],
        };
        const result = (await parseTmjWithExternals(json, resolver))!;
        expect(resolver).toHaveBeenCalledTimes(1);
        expect(result.tilesets[0]).toEqual({
            name: 'terrain', image: 'textures/terrain.png', firstGid: 1,
            tileWidth: 16, tileHeight: 16, columns: 8, tileCount: 64,
            margin: 0, spacing: 0,
        });
        expect(result.collisionTileIds).toEqual([3]);
        expect(result.tileAnimations.get(4)).toEqual([
            { tileId: 4, duration: 100 }, { tileId: 5, duration: 150 },
        ]);
    });

    it('reports the external tileset path when the payload is not a tileset object', async () => {
        const json = { width: 1, height: 1, tilewidth: 16, tileheight: 16,
            tilesets: [{ firstgid: 1, source: '../sets/broken.tsj' }], layers: [] };
        await expect(parseTmjWithExternals(json, async () => 'null', { document: 'assets/maps/level.tmj' }))
            .rejects.toThrow(/assets\/sets\/broken\.tsj.*JSON (?:object|tileset)/);
    });

    it('parseTmjWithExternals never invokes the resolver for inline-only maps', async () => {
        const resolver = vi.fn();
        const json = {
            width: 4, height: 4, tilewidth: 16, tileheight: 16,
            tilesets: [{ firstgid: 1, name: 'ts', image: 'ts.png', tilewidth: 16, tileheight: 16, columns: 4, tilecount: 16 }],
            layers: [],
        };
        const result = await parseTmjWithExternals(json, resolver as never);
        expect(result).not.toBeNull();
        expect(resolver).not.toHaveBeenCalled();
    });
});

describe('parseTmjJson — Phase C: collision tile IDs', () => {
    it('should collect tile IDs with collision=true property', () => {
        const json = {
            width: 2, height: 1, tilewidth: 32, tileheight: 32,
            tilesets: [{
                firstgid: 1,
                name: 'ts',
                image: 'ts.png',
                tilewidth: 32,
                tileheight: 32,
                columns: 4,
                tilecount: 16,
                tiles: [
                    { id: 0, properties: [{ name: 'collision', value: true }] },
                    { id: 3, properties: [{ name: 'collision', value: true }] },
                    { id: 5, properties: [{ name: 'decoration', value: true }] },
                ],
            }],
            layers: [{ type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true, data: [1, 4] }],
        };
        const result = parseTmjJson(json);
        expect(result!.collisionTileIds).toContain(1);
        expect(result!.collisionTileIds).toContain(4);
        expect(result!.collisionTileIds).not.toContain(6);
        expect(result!.collisionTileIds).toHaveLength(2);
    });

    it('should return empty collisionTileIds when no collision properties', () => {
        const json = {
            width: 2, height: 1, tilewidth: 32, tileheight: 32,
            tilesets: [{ firstgid: 1, name: 'ts', image: 'ts.png', tilewidth: 32, tileheight: 32, columns: 4, tilecount: 16 }],
            layers: [{ type: 'tilelayer', name: 'L', width: 2, height: 1, visible: true, data: [1, 2] }],
        };
        const result = parseTmjJson(json);
        expect(result!.collisionTileIds).toEqual([]);
    });
});

describe('mergeCollisionTiles', () => {
    it('should merge a single collision tile', () => {
        const tiles = new Uint16Array([1, 0, 0, 0]);
        const result = mergeCollisionTiles(tiles, 2, 2, new Set([1]));
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({ col: 0, row: 0, width: 1, height: 1 });
    });

    it('should merge a horizontal row of tiles', () => {
        const tiles = new Uint16Array([1, 1, 1, 0, 0, 0]);
        const result = mergeCollisionTiles(tiles, 3, 2, new Set([1]));
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({ col: 0, row: 0, width: 3, height: 1 });
    });

    it('should merge a vertical column of tiles', () => {
        const tiles = new Uint16Array([
            1, 0,
            1, 0,
            1, 0,
        ]);
        const result = mergeCollisionTiles(tiles, 2, 3, new Set([1]));
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({ col: 0, row: 0, width: 1, height: 3 });
    });

    it('should merge a rectangular block', () => {
        const tiles = new Uint16Array([
            1, 1, 0,
            1, 1, 0,
            0, 0, 0,
        ]);
        const result = mergeCollisionTiles(tiles, 3, 3, new Set([1]));
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({ col: 0, row: 0, width: 2, height: 2 });
    });

    it('should produce separate rectangles for non-contiguous tiles', () => {
        const tiles = new Uint16Array([
            1, 0, 1,
            0, 0, 0,
            1, 0, 1,
        ]);
        const result = mergeCollisionTiles(tiles, 3, 3, new Set([1]));
        expect(result).toHaveLength(4);
    });

    it('should return empty for no collision tiles', () => {
        const tiles = new Uint16Array([0, 0, 0, 0]);
        const result = mergeCollisionTiles(tiles, 2, 2, new Set([1]));
        expect(result).toHaveLength(0);
    });

    it('should handle multiple collision tile IDs', () => {
        const tiles = new Uint16Array([1, 2, 3, 0]);
        const result = mergeCollisionTiles(tiles, 2, 2, new Set([1, 2]));
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({ col: 0, row: 0, width: 2, height: 1 });
    });

    it('should handle L-shaped tiles as multiple rects', () => {
        const tiles = new Uint16Array([
            1, 1,
            1, 0,
        ]);
        const result = mergeCollisionTiles(tiles, 2, 2, new Set([1]));
        expect(result).toHaveLength(2);
        const totalArea = result.reduce((sum, r) => sum + r.width * r.height, 0);
        expect(totalArea).toBe(3);
    });
});

describe('loadTiledCollisionObjects', () => {
    function createMockWorld(): World {
        let nextId = 1;
        const components = new Map<number, Map<string, any>>();

        return {
            spawn: vi.fn(() => {
                const id = nextId++ as Entity;
                components.set(id, new Map());
                return id;
            }),
            insert: vi.fn((entity: Entity, comp: any, data: any) => {
                const map = components.get(entity)!;
                map.set(comp._name, data);
            }),
            setParent: vi.fn(),
            get: vi.fn((entity: Entity, comp: any) => {
                return components.get(entity)?.get(comp._name) ?? null;
            }),
        } as unknown as World;
    }

    const makeObject = (o: Partial<TiledObjectData>): TiledObjectData => ({
        id: 1, name: '', type: '', visible: true, shape: 'rect', x: 0, y: 0,
        width: 0, height: 0, rotation: 0, vertices: null, properties: new Map(),
        ...o,
    });
    const makeGroup = (name: string, objects: TiledObjectData[], properties?: Map<string, unknown>): TiledObjectGroupData => ({
        name, visible: true, properties: properties ?? new Map(), objects,
    });
    const makeMap = (groups: TiledObjectGroupData[]): TiledMapData => ({
        width: 10, height: 10, tileWidth: 32, tileHeight: 32,
        orientation: 'orthogonal', hexSideLength: 0, staggerAxis: 'y', staggerIndex: 'odd',
        layers: [], tilesets: [], collisionTileIds: [],
        tileAnimations: new Map(), tileProperties: new Map(),
        objectGroups: groups,
    });

    it('generates collision only for visible shapes, including visibility inherited from a parent group', () => {
        const world = createMockWorld();
        const rect = { id: 1, width: 16, height: 16, x: 16, y: 32 };
        const map = parseTmjJson({ width: 4, height: 4, tilewidth: 16, tileheight: 16, layers: [
            { type: 'group', visible: false, layers: [{ type: 'objectgroup', name: 'Hidden parent', objects: [rect] }] },
            { type: 'objectgroup', name: 'Collision', objects: [
                { ...rect, id: 2, visible: false }, { ...rect, id: 3, gid: 1 }, { ...rect, id: 4, point: true },
                { ...rect, id: 5, x: 48 },
            ] },
        ] })!;

        const entities = loadTiledCollisionObjects(world, map, 0, 0);
        expect(entities).toHaveLength(1);
        expect(world.get(entities[0]!, Transform).position).toEqual({ x: 56, y: -40, z: 0 });
    });

    it('should place rect colliders on the tile convention (top-left origin, y-down)', () => {
        const world = createMockWorld();
        const mapData = makeMap([makeGroup('Collision', [
            makeObject({ shape: 'rect', x: 64, y: 96, width: 32, height: 32 }),
        ])]);

        const entities = loadTiledCollisionObjects(world, mapData, 0, 0);
        expect(entities).toHaveLength(1);

        const insertCalls = (world.insert as any).mock.calls;
        const rbInsert = insertCalls.find((c: any) => c[1]._name === 'RigidBody2D');
        expect(rbInsert[2].bodyType).toBe(0);

        // Centre (80, 112) in Tiled pixels -> world (80, -112), like a tile at that spot.
        const tfInsert = insertCalls.find((c: any) => c[1]._name === 'Transform');
        expect(tfInsert[2].position).toEqual({ x: 80, y: -112, z: 0 });

        const boxInsert = insertCalls.find((c: any) => c[1]._name === 'BoxCollider2D');
        expect(boxInsert[2].halfExtents).toEqual({ x: 16, y: 16 });
    });

    it('should divide collider geometry by pixelsPerUnit (positions stay pixels)', () => {
        const world = createMockWorld();
        const mapData = makeMap([makeGroup('Collision', [
            makeObject({ shape: 'rect', x: 64, y: 96, width: 32, height: 32 }),
        ])]);

        loadTiledCollisionObjects(world, mapData, 0, 0, 100);

        const insertCalls = (world.insert as any).mock.calls;
        expect(insertCalls.find((c: any) => c[1]._name === 'Transform')[2].position)
            .toEqual({ x: 80, y: -112, z: 0 });
        expect(insertCalls.find((c: any) => c[1]._name === 'BoxCollider2D')[2].halfExtents)
            .toEqual({ x: 0.16, y: 0.16 });
    });

    it('should create CircleCollider2D on the mean semi-axis for ellipse objects', () => {
        const world = createMockWorld();
        const mapData = makeMap([makeGroup('Collision', [
            makeObject({ shape: 'ellipse', x: 0, y: 0, width: 64, height: 32 }),
        ])]);

        loadTiledCollisionObjects(world, mapData, 0, 0);

        const insertCalls = (world.insert as any).mock.calls;
        const circleInsert = insertCalls.find((c: any) => c[1]._name === 'CircleCollider2D');
        expect(circleInsert[2].radius).toBe(24);
        expect(insertCalls.find((c: any) => c[1]._name === 'Transform')[2].position)
            .toEqual({ x: 32, y: -16, z: 0 });
    });

    it('should skip point objects', () => {
        const world = createMockWorld();
        const mapData = makeMap([makeGroup('Points', [
            makeObject({ shape: 'point', x: 10, y: 20 }),
        ])]);

        const entities = loadTiledCollisionObjects(world, mapData, 0, 0);
        expect(entities).toHaveLength(0);
        expect(world.spawn).not.toHaveBeenCalled();
    });

    it('should create a real PolygonCollider2D (y-flipped local verts) for small polygons', () => {
        const world = createMockWorld();
        const mapData = makeMap([makeGroup('Polys', [
            makeObject({ shape: 'polygon', x: 16, y: 48, vertices: [0, 0, 40, 0, 40, 20, 0, 20] }),
        ])]);

        loadTiledCollisionObjects(world, mapData, 0, 0);

        const insertCalls = (world.insert as any).mock.calls;
        const polyInsert = insertCalls.find((c: any) => c[1]._name === 'PolygonCollider2D');
        expect(polyInsert[2].vertices).toEqual([
            { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: -20 }, { x: 0, y: -20 },
        ]);
        expect(insertCalls.find((c: any) => c[1]._name === 'Transform')[2].position)
            .toEqual({ x: 16, y: -48, z: 0 });
    });

    it('should create an open ChainCollider2D for polylines', () => {
        const world = createMockWorld();
        const mapData = makeMap([makeGroup('Terrain', [
            makeObject({ shape: 'polyline', x: 0, y: 64, vertices: [0, 0, 32, -16, 64, 0, 96, 8] }),
        ])]);

        loadTiledCollisionObjects(world, mapData, 0, 0, 2);

        const insertCalls = (world.insert as any).mock.calls;
        const chainInsert = insertCalls.find((c: any) => c[1]._name === 'ChainCollider2D');
        expect(chainInsert[2].isLoop).toBe(false);
        expect(chainInsert[2].points).toEqual([
            { x: 0, y: 0 }, { x: 16, y: 8 }, { x: 32, y: 0 }, { x: 48, y: -4 },
        ]);
        expect(insertCalls.find((c: any) => c[1]._name === 'Transform')[2].position)
            .toEqual({ x: 0, y: -64, z: 0 });
    });

    it('should fall back to the bounding box for polygons over the Box2D vertex cap', () => {
        const world = createMockWorld();
        const verts: number[] = [];
        for (let i = 0; i < 10; i++) {
            const a = (i / 10) * Math.PI * 2;
            verts.push(Math.cos(a) * 50, Math.sin(a) * 50);
        }
        const mapData = makeMap([makeGroup('Blob', [
            makeObject({ shape: 'polygon', x: 100, y: 100, vertices: verts }),
        ])]);

        loadTiledCollisionObjects(world, mapData, 0, 0);

        const insertCalls = (world.insert as any).mock.calls;
        expect(insertCalls.find((c: any) => c[1]._name === 'PolygonCollider2D')).toBeUndefined();
        const boxInsert = insertCalls.find((c: any) => c[1]._name === 'BoxCollider2D');
        expect(boxInsert[2].halfExtents.x).toBeCloseTo(50, 3);
    });

    it('should rotate about the object anchor like Tiled (clockwise degrees)', () => {
        const world = createMockWorld();
        const mapData = makeMap([makeGroup('Collision', [
            makeObject({ shape: 'rect', x: 0, y: 0, width: 64, height: 16, rotation: 90 }),
        ])]);

        loadTiledCollisionObjects(world, mapData, 0, 0);

        const insertCalls = (world.insert as any).mock.calls;
        const tf = insertCalls.find((c: any) => c[1]._name === 'Transform')[2];
        // Anchor-pivot rotation moves the centre to (-8, 32) in Tiled pixels -> world (-8, -32).
        expect(tf.position.x).toBeCloseTo(-8, 5);
        expect(tf.position.y).toBeCloseTo(-32, 5);
        // World rotation is the negative angle (y-flip mirrors the direction).
        expect(tf.rotation.z).toBeCloseTo(Math.sin(-Math.PI / 4), 5);
        expect(tf.rotation.w).toBeCloseTo(Math.cos(-Math.PI / 4), 5);
    });
});

describe('isCollisionObjectGroup', () => {
    const group = (name: string, properties?: Map<string, unknown>): TiledObjectGroupData =>
        ({ name, visible: true, properties: properties ?? new Map(), objects: [] });

    it('matches a collision=true group property', () => {
        expect(isCollisionObjectGroup(group('Walls', new Map([['collision', true]])))).toBe(true);
    });

    it('matches a group named collision (case-insensitive)', () => {
        expect(isCollisionObjectGroup(group('Collision'))).toBe(true);
        expect(isCollisionObjectGroup(group('collision'))).toBe(true);
    });

    it('rejects unmarked groups', () => {
        expect(isCollisionObjectGroup(group('Spawns'))).toBe(false);
        expect(isCollisionObjectGroup(group('Walls', new Map([['collision', false]])))).toBe(false);
    });
});

describe('loadTiledMap — collision integration', () => {
    function createMockWorld(): World {
        let nextId = 1;
        const components = new Map<number, Map<string, any>>();

        return {
            spawn: vi.fn(() => {
                const id = nextId++ as Entity;
                components.set(id, new Map());
                return id;
            }),
            insert: vi.fn((entity: Entity, comp: any, data: any) => {
                const map = components.get(entity)!;
                map.set(comp._name, data);
            }),
            setParent: vi.fn(),
            getEntitiesWithComponents: vi.fn(() => []),
            get: vi.fn((entity: Entity, comp: any) => {
                return components.get(entity)?.get(comp._name) ?? null;
            }),
        } as unknown as World;
    }

    const defaultLayerProps = {
        opacity: 1,
        tintColor: { r: 1, g: 1, b: 1, a: 1 },
        parallaxX: 1,
        parallaxY: 1,
    };

    it('should generate collision entities from objectGroups', () => {
        const world = createMockWorld();
        const mapData: TiledMapData = {
            width: 10, height: 10, tileWidth: 32, tileHeight: 32,
            layers: [{
                name: 'Ground', width: 10, height: 10, visible: true,
                tiles: new Uint16Array(100),
                ...defaultLayerProps,
            }],
            tilesets: [{ name: 'ts', image: 'ts.png', tileWidth: 32, tileHeight: 32, columns: 4, tileCount: 16 }],
            objectGroups: [{
                name: 'Collision',
                objects: [
                    { shape: 'rect' as const, x: 0, y: 0, width: 32, height: 32, rotation: 0, vertices: null, properties: new Map() },
                ],
            }],
            collisionTileIds: [],
        };

        const entities = loadTiledMap(world, mapData, new Map([['ts.png', 1]]));
        expect(entities).toHaveLength(2);
    });

    it('should skip collision generation when generateObjectCollision=false', () => {
        const world = createMockWorld();
        const mapData: TiledMapData = {
            width: 10, height: 10, tileWidth: 32, tileHeight: 32,
            layers: [{
                name: 'Ground', width: 10, height: 10, visible: true,
                tiles: new Uint16Array(100),
                ...defaultLayerProps,
            }],
            tilesets: [{ name: 'ts', image: 'ts.png', tileWidth: 32, tileHeight: 32, columns: 4, tileCount: 16 }],
            objectGroups: [{
                name: 'Collision',
                objects: [
                    { shape: 'rect' as const, x: 0, y: 0, width: 32, height: 32, rotation: 0, vertices: null, properties: new Map() },
                ],
            }],
            collisionTileIds: [],
        };

        const entities = loadTiledMap(world, mapData, new Map([['ts.png', 1]]), {
            generateObjectCollision: false,
        });
        expect(entities).toHaveLength(1);
    });

    describe('spawnObjectRegion (object → Trigger-Area / solid-region convergence)', () => {
        const obj = (over: Partial<Record<string, unknown>>) => ({
            id: 7, name: 'gate', type: 'door', visible: true, rotation: 0,
            x: 100, y: 50, width: 40, height: 20, vertices: null,
            properties: new Map([['event', 'open']]),
            ...over,
        }) as never;

        it('rect (sensor) → parented Marker + static body + SENSOR box (metres), props carried', () => {
            const world = createMockWorld();
            const parent = world.spawn();
            const e = spawnObjectRegion(world, obj({ shape: 'rect' }), parent, 100, true);
            expect(e).not.toBeNull();
            expect(world.get(e!, Marker)).toEqual({ type: 'door', properties: { event: 'open' } });
            expect(world.get(e!, RigidBody2D).bodyType).toBe(0); // Static
            const box = world.get(e!, BoxCollider2D);
            expect(box.isSensor).toBe(true);
            expect(box.halfExtents).toEqual({ x: 40 * 0.5 / 100, y: 20 * 0.5 / 100 });
            expect(world.get(e!, Transform).position).toEqual({ x: 120, y: -60, z: 0 }); // local centre, y-up
            expect(world.setParent).toHaveBeenCalledWith(e, parent);
        });

        it('sensor=false → the SAME shape as a SOLID collider (collision-group geometry)', () => {
            const world = createMockWorld();
            const e = spawnObjectRegion(world, obj({ shape: 'rect' }), world.spawn(), 100, false);
            expect(world.get(e!, BoxCollider2D).isSensor).toBe(false);
            expect(world.get(e!, RigidBody2D).bodyType).toBe(0);
        });

        it('ellipse → circle on the mean semi-axis; polyline → open chain', () => {
            const world = createMockWorld();
            const c = world.get(spawnObjectRegion(world, obj({ shape: 'ellipse', width: 80, height: 40 }), world.spawn(), 100, true)!, CircleCollider2D);
            expect(c.isSensor).toBe(true);
            expect(c.radius).toBeCloseTo((80 + 40) * 0.25 / 100);
            const chain = world.get(spawnObjectRegion(world, obj({ shape: 'polyline', vertices: [0, 0, 10, 0, 10, 10] }), world.spawn(), 100, false)!, ChainCollider2D);
            expect(chain.isLoop).toBe(false);
            // A sensor-group polyline is skipped (open chains have no sensor mode).
            expect(spawnObjectRegion(world, obj({ shape: 'polyline', vertices: [0, 0, 10, 10] }), world.spawn(), 100, true)).toBeNull();
        });

        it('polygon (≤8 pts) → polygon; point / gid → null (projected elsewhere)', () => {
            const world = createMockWorld();
            expect(world.get(spawnObjectRegion(world, obj({ shape: 'polygon', vertices: [0, 0, 30, 0, 30, 30] }), world.spawn(), 100, true)!, PolygonCollider2D).isSensor).toBe(true);
            expect(spawnObjectRegion(world, obj({ shape: 'point' }), world.spawn(), 100, true)).toBeNull();
            expect(spawnObjectRegion(world, obj({ shape: 'rect', gid: 5 }), world.spawn(), 100, true)).toBeNull();
        });

        it('shares ONE shape→collider decision with generateObjectCollision (the runtime path)', () => {
            // The same object, projected by the region path (parented, sensor-capable) and by
            // the legacy runtime collider path (world-placed), must yield the SAME collider
            // geometry + local placement — both now route through attachObjectShape, so they
            // can never silently re-diverge. generateObjectCollision at origin 0 == the
            // region's parent-local space; sensor=false makes the region collider solid too.
            const shapes: Partial<Record<string, unknown>>[] = [
                { shape: 'rect', width: 40, height: 20 },
                { shape: 'ellipse', width: 80, height: 40 },
                { shape: 'polygon', vertices: [0, 0, 30, 0, 30, 30] },
                { shape: 'polyline', vertices: [0, 0, 10, 0, 10, 10] },
            ];
            for (const s of shapes) {
                const o = obj({ ...s, x: 0, y: 0, rotation: 0 });
                const rw = createMockWorld();
                const region = spawnObjectRegion(rw, o, rw.spawn(), 100, false)!;
                const lw = createMockWorld();
                const legacy = generateObjectCollision(
                    lw, [{ name: 'g', visible: true, properties: new Map(), objects: [o] } as never], 0, 0, 100,
                )[0];
                for (const C of [BoxCollider2D, CircleCollider2D, PolygonCollider2D, ChainCollider2D]) {
                    expect(rw.get(region, C)).toEqual(lw.get(legacy, C));
                }
                expect(rw.get(region, Transform).position).toEqual(lw.get(legacy, Transform).position);
            }
        });
    });

    it('should generate tile collision from collisionTileIds option', () => {
        const world = createMockWorld();
        const tiles = new Uint16Array([1, 1, 0, 0]);
        const mapData: TiledMapData = {
            width: 2, height: 2, tileWidth: 32, tileHeight: 32,
            layers: [{
                name: 'Ground', width: 2, height: 2, visible: true,
                tiles,
                ...defaultLayerProps,
            }],
            tilesets: [{ name: 'ts', image: 'ts.png', tileWidth: 32, tileHeight: 32, columns: 4, tileCount: 16 }],
            objectGroups: [],
            collisionTileIds: [],
        };

        const entities = loadTiledMap(world, mapData, new Map([['ts.png', 1]]), {
            collisionTileIds: [1],
        });
        expect(entities.length).toBeGreaterThan(1);
    });
});

describe('generateLayerCollision (B2-1 runtime tile collision)', () => {
    interface MockEntity { Transform?: any; RigidBody2D?: any; BoxCollider2D?: any }

    function createMockWorld(): { world: World; store: Map<number, MockEntity> } {
        let nextId = 1;
        const store = new Map<number, MockEntity>();
        const world = {
            spawn: vi.fn(() => {
                const id = nextId++ as Entity;
                store.set(id, {});
                return id;
            }),
            insert: vi.fn((entity: Entity, comp: any, data: any) => {
                (store.get(entity) as any)[comp._name] = data;
            }),
        } as unknown as World;
        return { world, store };
    }

    it('merges a solid block into one centered static box collider', () => {
        const { world, store } = createMockWorld();
        // 2×2 grid, all tile id 1 (collidable), 16px tiles → one merged 32×32 rect.
        const tiles = new Uint16Array([1, 1, 1, 1]);
        const ents = generateLayerCollision(world, tiles, 2, 2, 16, 16, new Set([1]), 0, 0);

        expect(ents).toHaveLength(1);
        const e = store.get(ents[0])!;
        // y-DOWN (matches the renderer): row 0 top edge at origin y=0, centre below.
        expect(e.Transform.position).toEqual({ x: 16, y: -16, z: 0 });
        expect(e.BoxCollider2D.halfExtents).toEqual({ x: 16, y: 16 });
        expect(e.RigidBody2D.bodyType).toBe(BodyType.Static);
    });

    it('places rows y-down so lower rows sit at more-negative world-Y', () => {
        const { world, store } = createMockWorld();
        // 1 column × 3 rows, only the BOTTOM row (row index 2, stored last) is collidable.
        const tiles = new Uint16Array([0, 0, 1]);
        const ents = generateLayerCollision(world, tiles, 1, 3, 10, 10, new Set([1]), 0, 0);

        expect(ents).toHaveLength(1);
        // row2 → worldY = -(2*10) - 5 = -25 (matches renderer `origin - ty*th - hh`).
        expect(store.get(ents[0])!.Transform.position).toEqual({ x: 5, y: -25, z: 0 });
    });

    it('offsets colliders by the tilemap entity world origin', () => {
        const { world, store } = createMockWorld();
        const tiles = new Uint16Array([1, 1, 1, 1]);
        const ents = generateLayerCollision(world, tiles, 2, 2, 16, 16, new Set([1]), 100, 200);
        expect(store.get(ents[0])!.Transform.position).toEqual({ x: 116, y: 184, z: 0 });
    });

    it('ignores non-collidable and empty tiles', () => {
        const { world } = createMockWorld();
        const tiles = new Uint16Array([0, 2, 0, 0]); // tile 2 not in the collision set
        expect(generateLayerCollision(world, tiles, 2, 2, 16, 16, new Set([1]), 0, 0)).toHaveLength(0);
    });

});
