// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import type { App, Plugin } from '../app/app';
import { engineApi } from '../ecs/bridge/engineApi';
import { Transform, TilemapLayer, Sprite, RuntimeOnly, Marker, type TilemapLayerData } from '../ecs/component';
import { Schedule } from '../ecs/system';
import { defineResource } from '../ecs/resource';
import type { SystemDef } from '../ecs/system';
import { initTilemapAPI, shutdownTilemapAPI, type TilemapToolkit, Tilemaps } from './tilemapAPI';
import { Tilemap } from './components';
import { registerWorldSceneComponentCodec } from '../scene/scene';
import { sceneAssetScopeForEntity } from '../scene/sceneManagerResource';
import { tiledLocalIdExists, type LoadedTilemapSource, type PublishedTilemap, type PublishedTileset } from './tilesetCache';
import { appRegistryAsset } from '../asset/registryLookup';
import { atlasCells, resolveTilesetModel, type ResolvedTileCollision, type ResolvedTileset } from './tilesetResolve';
import { tilemapLayerTilesetRefs } from './layerTilesetRefs';
import { isCollisionPaletteRef, buildCollisionPaletteModel, parseCollisionMaterial } from './collisionPalette';
import { _bindTileCollisionLookup, type LayerCollisionTable } from './tileQuery';
import {
    chunkColliderPlan, exposedCollisionTiles,
    spawnObjectRegion, isCollisionObjectGroup, decodeTiledGid, initializeTiledLayer, tiledLayerComponent, tiledGridLayout,
    applyTiledLayerMetadata, tiledAnimationLayers,
} from './tiledLoader';
import { decodeTilemapChunks, type DecodedChunk } from './chunkCodec';
import type { CollisionChunkSnapshot } from './nativeCollisionChunks';
import { Assets, type AssetsData } from '../asset/AssetPlugin';
import { resolveAssetKey } from '../asset/resolveAssetKey';
import { LazyTilesetLoads } from './lazyTilesetLoads';
import { Time } from '../ecs/resource';
import { playModeOnly } from '../ecs/env';
import { log } from '../util/logger';
import type { Entity } from '../types';
import type { World } from '../ecs/world';
import { TilemapOrientation, usesStagger, type TileGridLayout } from './tileGeometry';
import { readPixelsPerUnit } from '../physics/pixelsPerUnit';


type LayerGridLayout = Required<TileGridLayout>;

function readLayerGridLayout(layer: TilemapLayerData, previous?: LayerGridLayout): LayerGridLayout {
    const orientation = layer.orientation ?? 0, hexSideLength = layer.hexSideLength ?? 0;
    const staggerAxisX = layer.staggerAxis === 1, staggerIndexEven = layer.staggerIndex === 1;
    if (previous && previous.orientation === orientation && previous.hexSideLength === hexSideLength
        && previous.staggerAxisX === staggerAxisX && previous.staggerIndexEven === staggerIndexEven) return previous;
    return { orientation, hexSideLength, staggerAxisX, staggerIndexEven };
}

interface CollisionInputs {
    outline: boolean;
    layout: LayerGridLayout;
    originX: number;
    originY: number;
    generation: number | undefined;
    revision: number | undefined;
    native: Map<string, CollisionChunkSnapshot> | null;
    width: number;
    height: number;
    pixelsPerUnit: number;
    ids: number[] | undefined;
    shapes: Map<number, ResolvedTileCollision> | undefined;
}

interface AppliedTilesets {
    version?: number;
    generation: number | undefined;
    entity?: object;
    scene?: object;
    tilesets: ResolvedTileset[];
}

/**
 * One app's tilemap runtime: derived layers, colliders, animations and resolved tilesets.
 * All of it is entity-keyed, so it belongs to one World; apps never share an instance.
 */
export class TilemapRuntime {
    private toolkit_: TilemapToolkit | null = null;
    private unregisterCodec_: (() => void) | null = null;
    private collisionInputs_ = new Map<number, CollisionInputs>();
    private applyTilesetRefs_: ((entity: number, refs: readonly string[]) => void) | null = null;
    private initializedLayers_ = new Set<number>();
    /** Last applied dimensions, compared separately so fractional sizes cannot alias. */
    private appliedCellSize_ = new Map<number, { x: number; y: number }>();
    /** Last applied layout and the native grid that received it. */
    private appliedGrid_ = new Map<number, { layout: LayerGridLayout; generation: number | undefined }>();
    private animatedLayers_ = new Set<number>();
    private stopTrackingDespawn_: (() => void) | null = null;
    private stopTrackingLayerRemoval_: (() => void) | null = null;
    /** Tilemap entity → the RuntimeOnly child layers derived from its `.tmj`. */
    private sourceLayerEntities_ = new Map<number, Entity[]>();
    private derivedLayers_ = new Set<number>();
    /** Tilemap entity → the source object its children came from. Identity is the change
     *  detector: a source edit, hot reload or invalidation each changes it, forcing a re-derive. */
    private sourceDerivedFrom_ = new Map<number, LoadedTilemapSource>();
    /** Static tile colliders per tilemap entity; play mode only. */
    private collisionEntities_ = new Map<number, Set<Entity>>();
    private collisionChunks_ = new Map<number, Map<string, { chunk: DecodedChunk; colliders: Map<string, Entity> }>>();
    /** Layers whose plain boxes are generated for exposed tiles only. */
    private collisionOutlines_ = new Set<number>();
    /** Properties last pushed per tile, so a swap can blank the old ones. */
    private appliedTileProperties_ = new Map<number, Map<number, Record<string, string>>>();
    /** Baked collidable tile ids, carried out-of-band in the scene. */
    private nativeCollisionIds_ = new Map<number, number[]>();
    /** Non-mergeable collision shapes by global id; one collider per cell. */
    private nativeTileShapes_ = new Map<number, Map<number, ResolvedTileCollision>>();
    /** `.estileset` refs in firstId order, carried out-of-band; the whole list resolves together. */
    private tilesetRefs_ = new Map<number, string[]>();
    /** Version and ownership of each installed tileset table. The built-in collision palette has neither. */
    private liveResolved_ = new Map<number, AppliedTilesets | null>();
    private lazyTilesetLoads_ = new LazyTilesetLoads();
    /** Derived Tiled child layer → its collision query table. */
    private derivedQueryTables_ = new Map<number, LayerCollisionTable>();
    /** Painted-layer query-table cache, invalidated by source-map identity. */
    private queryTableCache_ = new Map<number, {
        ids: number[] | undefined;
        shapes: Map<number, ResolvedTileCollision> | undefined;
        table: LayerCollisionTable;
    }>();

    install(app: App): void {
        // A core built without ES_ENABLE_TILEMAP warns once instead of throwing on the first tile.
        const engine = engineApi(app);
        if (!engine || typeof engine.tilemap_initLayer !== 'function') {
            log.warn('tilemap', 'this engine core has no tilemap support — layers will not render');
            return;
        }
        const TilemapAPI = initTilemapAPI(engine, this, app.world);
        this.toolkit_ = TilemapAPI;
        app.insertResource(Tilemaps, TilemapAPI);

        const nativeCollisionIds = this.nativeCollisionIds_;
        const nativeTileShapes = this.nativeTileShapes_;
        const animatedLayers = this.animatedLayers_ = tiledAnimationLayers(app.world);
        const tilesetRefs = this.tilesetRefs_;
        const liveResolved = this.liveResolved_;
        const lazyTilesetLoads = this.lazyTilesetLoads_;
        let tilesetRefsChanged = true;
        let observedAssets: AssetsData | null | undefined;

        const clearTilesetData = (entity: number): void => {
            TilemapAPI.setTilesets(entity, []);
            if (animatedLayers.delete(entity)) TilemapAPI.clearTileAnimations(entity);
            this.applyTileProperties_(TilemapAPI, entity, new Map());
            nativeCollisionIds.delete(entity);
            nativeTileShapes.delete(entity);
            liveResolved.delete(entity);
        };

        // The only writer of a layer's ref list, shared by the scene codec and TilemapLiveSync.
        const applyTilesetRefs = (entity: number, refs: readonly string[]): void => {
            const clean = refs.filter((r): r is string => typeof r === 'string' && r !== '');
            const previous = tilesetRefs.get(entity);
            if ((previous?.length ?? 0) === clean.length && (!previous || previous.every((ref, index) => ref === clean[index]))) {
                // Reapply after an explicit push or scene import. Retain the installed table's ownership until then.
                const applied = liveResolved.get(entity);
                if (applied) applied.version = undefined;
                else liveResolved.delete(entity);
                return;
            }
            // IDs belong to the old table until it is retired. A replacement can still be loading.
            if (previous) clearTilesetData(entity);
            tilesetRefsChanged = true;
            if (clean.length > 0) tilesetRefs.set(entity, clean);
            else tilesetRefs.delete(entity);
        };
        this.applyTilesetRefs_ = applyTilesetRefs;

        _bindTileCollisionLookup((layer) => {
            const derived = this.derivedQueryTables_.get(layer);
            if (derived) return derived;
            const ids = this.nativeCollisionIds_.get(layer);
            const shapes = this.nativeTileShapes_.get(layer);
            if (!ids && !shapes) return null;
            const cached = this.queryTableCache_.get(layer);
            if (cached && cached.ids === ids && cached.shapes === shapes) return cached.table;
            const table: LayerCollisionTable = { boxIds: new Set(ids ?? []), shapes: shapes ?? new Map() };
            this.queryTableCache_.set(layer, { ids, shapes, table });
            return table;
        }, this, app.world);

        this.unregisterCodec_ = registerWorldSceneComponentCodec(app.world, 'TilemapLayer', {
            exportData: (entity, data) => {
                const blob = TilemapAPI.exportChunks(entity);
                if (blob) data.chunks = blob;
                const ids = nativeCollisionIds.get(entity);
                if (ids && ids.length > 0) data.collidableTileIds = ids.slice();
                const refs = tilesetRefs.get(entity);
                if (refs && refs.length > 0) {
                    data.tilesetAssets = refs.slice();
                    // The singular field lets an older runtime still render the first tileset.
                    data.tilesetAsset = refs[0];
                }
            },
            outOfBandFields: ['chunks', 'collidableTileIds', 'tilesetAsset', 'tilesetAssets'],
            importData: (entity, outOfBand) => {
                const blob = outOfBand.chunks;
                if (typeof blob === 'string' && blob !== '') {
                    const hadGrid = TilemapAPI.hasLayer(entity);
                    if (TilemapAPI.importChunks(entity, blob)) {
                        this.initializedLayers_.add(entity);
                        // Import can recreate a grid with placeholder geometry when the entity had no native layer.
                        if (!hadGrid) this.appliedCellSize_.delete(entity);
                    } else {
                        log.error('tilemap', 'Could not load saved tiles. The chunk data is damaged'
                            + ' or contains a tile ID this engine cannot represent.');
                    }
                } else if ('chunks' in outOfBand && (blob === undefined || blob === '')) {
                    TilemapAPI.setTiles(entity, new Uint16Array(0));
                }
                applyTilesetRefs(entity, tilemapLayerTilesetRefs(outOfBand));
                const ids = outOfBand.collidableTileIds;
                if (Array.isArray(ids) && ids.length > 0) {
                    nativeCollisionIds.set(entity, ids.map(Number).filter((n) => Number.isInteger(n)));
                } else {
                    nativeCollisionIds.delete(entity);
                }
            },
        });

        const world = app.world;
        const initializedLayers = this.initializedLayers_;
        const appliedCellSize = this.appliedCellSize_;
        const appliedGrid = this.appliedGrid_;
        const sourceLayerEntities = this.sourceLayerEntities_;
        const collisionEntities = this.collisionEntities_;
        const removeLayer = (entity: Entity): void => {
            TilemapAPI.destroyLayer(entity);
            initializedLayers.delete(entity);
            this.clearLayerCollision_(world, entity);
            appliedCellSize.delete(entity);
            appliedGrid.delete(entity);
            nativeCollisionIds.delete(entity);
            nativeTileShapes.delete(entity);
            if (tilesetRefs.delete(entity)) tilesetRefsChanged = true;
            liveResolved.delete(entity);
            animatedLayers.delete(entity);
            this.queryTableCache_.delete(entity);
            this.derivedQueryTables_.delete(entity);
            this.derivedLayers_.delete(entity);
            this.collisionOutlines_.delete(entity);
            this.appliedTileProperties_.delete(entity);
        };
        this.stopTrackingLayerRemoval_ = world.onComponentRemoval(TilemapLayer, removeLayer);
        this.stopTrackingDespawn_ = world.onDespawn(entity => {
            // Scene imports and editor pushes can leave metadata before the first sync initializes the layer.
            if (initializedLayers.has(entity) || animatedLayers.has(entity) || tilesetRefs.has(entity)
                || nativeCollisionIds.has(entity) || this.collisionOutlines_.has(entity)) removeLayer(entity);
        });
        let checkedWorldVersion = -1;
        let checkedLifetime = world.entityLifetime;

        const tilemapSyncSystem: SystemDef = {
            _id: Symbol('TilemapSyncSystem'),
            _name: 'TilemapSyncSystem',
            _params: [],
            _fn: () => {
                // Tile colliders exist only in play mode and are never serialized; Stop drops them.
                const playMode = playModeOnly();
                const assets = app.getResource(Assets);
                const version = assets?.registryAssetVersion?.('tileset') ?? 0;
                const scopedTilesets = assets?.hasScopedRegistryAssets?.('tileset');
                if (assets !== observedAssets) {
                    // The same path can name a different asset here. Drop the old native tables before releasing their leases.
                    for (const [entity, applied] of liveResolved) if (applied !== null) clearTilesetData(entity);
                    lazyTilesetLoads.reset();
                    observedAssets = assets;
                }
                // Physics uses metres and tiles use pixels; colliders divide by pixelsPerUnit.
                const pixelsPerUnit = readPixelsPerUnit(world);
                if (!playMode && collisionEntities.size > 0) {
                    for (const entity of collisionEntities.keys()) this.clearLayerCollision_(world, entity);
                }

                const layerEntities = world.getEntitiesWithComponents(
                    [TilemapLayer, Transform],
                );

                // Membership and Transform presence can only drift after a structural change or world reset.
                const worldVersion = world.getWorldVersion(), lifetime = world.entityLifetime;
                if (worldVersion !== checkedWorldVersion || lifetime !== checkedLifetime) {
                    checkedWorldVersion = worldVersion;
                    checkedLifetime = lifetime;
                    for (const entity of initializedLayers) {
                        if (!world.valid(entity as Entity) || !world.has(entity as Entity, TilemapLayer)
                            || (appliedCellSize.has(entity) && !world.has(entity as Entity, Transform))) {
                            removeLayer(entity as Entity);
                        }
                    }
                }

                if (lazyTilesetLoads.size > 0 && tilesetRefsChanged) {
                    // A disabled layer still owns its tileset references.
                    const referenced = new Set<string>();
                    for (const [entity, refs] of tilesetRefs) {
                        if (!world.valid(entity as Entity)) continue;
                        for (const ref of refs) referenced.add(resolveAssetKey(assets, ref));
                    }
                    lazyTilesetLoads.prune(referenced);
                    tilesetRefsChanged = false;
                }

                for (const entity of layerEntities) {
                    const layerData = world.tryGet(entity, TilemapLayer) as TilemapLayerData | null;
                    if (!layerData) continue;

                    const refs = tilesetRefs.get(entity);
                    const hasTileset = this.derivedLayers_.has(entity) || animatedLayers.has(entity)
                        || !!layerData.tileset || !!refs?.length;
                    // A saved grid still needs the authored geometry while it has no tileset.
                    if (!hasTileset && !initializedLayers.has(entity)) continue;

                    // The renderer reads visual fields off the component; only the chunk store
                    // is initialized here. importChunks creates layers at a placeholder size,
                    // so re-push `cellSize` whenever it drifts (initInfiniteLayer keeps chunks).
                    const cellSize = layerData.cellSize;
                    const appliedSize = appliedCellSize.get(entity);
                    let reinit = false;
                    if (!appliedSize) {
                        TilemapAPI.initInfiniteLayer(
                            entity, layerData.cellSize.x, layerData.cellSize.y,
                        );
                        initializedLayers.add(entity);
                        appliedCellSize.set(entity, { x: cellSize.x, y: cellSize.y });
                        reinit = true;
                    } else if (appliedSize.x !== cellSize.x || appliedSize.y !== cellSize.y) {
                        TilemapAPI.initInfiniteLayer(
                            entity, layerData.cellSize.x, layerData.cellSize.y,
                        );
                        appliedCellSize.set(entity, { x: cellSize.x, y: cellSize.y });
                        reinit = true;
                    }

                    // Push the grid layout on an edit, or after a (re)init reset the native grid state.
                    const generation = TilemapAPI.getGeneration(entity);
                    const grid = appliedGrid.get(entity);
                    const layout = readLayerGridLayout(layerData, grid?.layout);
                    const newGrid = generation !== undefined && grid?.generation !== generation;
                    if (generation !== 0 && (reinit || newGrid || grid?.layout !== layout)) {
                        if (reinit || newGrid) TilemapAPI.setOriginEntity(entity, entity);
                        TilemapAPI.setGridType(entity, layout.orientation);
                        TilemapAPI.setHexParams(entity, layout.hexSideLength, layout.staggerAxisX, layout.staggerIndexEven);
                        appliedGrid.set(entity, { layout, generation });
                    }

                    if (!hasTileset) {
                        this.clearLayerCollision_(world, entity);
                        continue;
                    }

                    // A resolved tileset belongs to its asset scopes and the native grid that received it.
                    const applied = liveResolved.get(entity);
                    const gridReplaced = generation !== undefined && applied?.generation !== generation;
                    const scoped = refs?.length && scopedTilesets && applied !== null;
                    const owner = scoped ? assets.entityScopes.scopeFor(entity, world)?.receiptSet : undefined;
                    const scene = scoped ? sceneAssetScopeForEntity(app, entity)?.receiptSet : undefined;
                    const needsTileset = applied === undefined || (applied !== null
                        && (gridReplaced || applied.version !== version || applied.entity !== owner || applied.scene !== scene));
                    // A collision layer installs the palette model directly: no render slots, no atlas.
                    if (refs && refs.length > 0 && needsTileset && isCollisionPaletteRef(refs)) {
                        const model = buildCollisionPaletteModel(parseCollisionMaterial(refs));
                        if (model.collidableTileIds.length > 0) nativeCollisionIds.set(entity, model.collidableTileIds);
                        else nativeCollisionIds.delete(entity);
                        if (model.tileShapes.size > 0) nativeTileShapes.set(entity, model.tileShapes);
                        else nativeTileShapes.delete(entity);
                        liveResolved.set(entity, null);
                    }

                    // Wait until every ref has loaded: the list resolves together so firstId
                    // ranges stay contiguous.
                    else if (refs && refs.length > 0 && needsTileset && generation !== 0) {
                        const resolvedList: ResolvedTileset[] = [];
                        for (const ref of refs) {
                            const r = appRegistryAsset<PublishedTileset>(app, 'tileset', ref, entity)?.resolved;
                            if (r) {
                                resolvedList.push(r);
                            } else if (assets) {
                                lazyTilesetLoads.request(assets, ref, resolveAssetKey(assets, ref));
                            }
                        }
                        if (resolvedList.length === refs.length) {
                            // A registry version change may have replaced a different layer's asset. Explicit pushes
                            // still reapply the table, including after importing baked collision data for the same refs.
                            const unchanged = applied?.version !== undefined && generation !== undefined && applied.generation === generation
                                && resolvedList.length === applied.tilesets.length
                                && resolvedList.every((tileset, index) => tileset === applied.tilesets[index]);
                            if (!unchanged) {
                                const model = resolveTilesetModel(resolvedList);
                                TilemapAPI.setTilesets(entity, model.slots);
                                TilemapAPI.clearTileAnimations(entity);
                                for (const [tileId, frames] of model.animations) TilemapAPI.setTileAnimation(entity, tileId, frames);
                                if (model.animations.size > 0) animatedLayers.add(entity);
                                else animatedLayers.delete(entity);
                                this.applyTileProperties_(TilemapAPI, entity, model.tileProperties ?? new Map());
                                if (model.collidableTileIds.length > 0) nativeCollisionIds.set(entity, model.collidableTileIds);
                                else nativeCollisionIds.delete(entity);
                                if (model.tileShapes.size > 0) nativeTileShapes.set(entity, model.tileShapes);
                                else nativeTileShapes.delete(entity);
                            }
                            liveResolved.set(entity, { version, generation, entity: owner, scene, tilesets: resolvedList });
                        }
                    }

                    this.syncLayerCollision_(world, entity, layerData, pixelsPerUnit, playMode, generation, layout);
                }

                const tilemapEntities = world.getEntitiesWithComponents(
                    [Tilemap, Transform],
                );
                for (const entity of tilemapEntities) {
                    if (world.tryGet(entity, TilemapLayer)) continue;

                    const tilemap = world.tryGet(entity, Tilemap) as { source: string } | null;

                    const cached = tilemap?.source ? appRegistryAsset<PublishedTilemap>(app, 'tilemap', tilemap.source, entity)?.source : undefined;

                    // Derived children mirror the current source; any change tears them down.
                    if (sourceLayerEntities.has(entity) && this.sourceDerivedFrom_.get(entity) !== cached) {
                        this.teardownDerived_(world, entity);
                    }
                    if (!cached) continue;

                    if (!sourceLayerEntities.has(entity)) {
                        const children: Entity[] = [];
                        const layout = tiledGridLayout(cached), gridType = layout.orientation;
                        // A missing texture still marks where its GIDs begin.
                        // Dropping that slot can make its IDs sample an earlier atlas.
                        if (cached.layers.length > 0 && cached.tilesets.length > 0 && !cached.tilesets.some(t => t.textureHandle)) {
                            log.error('tilemap',
                                `Tiled map on entity ${entity}: none of its ${cached.tilesets.length} `
                                + 'tileset texture(s) loaded — tiles will NOT render (collision still '
                                + 'works). See earlier [tilemap] load errors for the failing image path(s).');
                        }

                        for (let i = 0; i < cached.layers.length; i++) {
                            const layer = cached.layers[i];
                            // Each Tiled layer becomes a RuntimeOnly child with a TilemapLayer,
                            // so the renderer treats it exactly like a painted layer.
                            const child = world.spawn(layer.name || `TiledLayer_${i}`);
                            world.insert(child, Transform, { position: { x: 0, y: 0, z: 0 } });
                            world.insert(child, TilemapLayer,
                                tiledLayerComponent(layer, cached.tileWidth, cached.tileHeight, i, layout));
                            world.insert(child, RuntimeOnly, {});
                            world.setParent(child, entity);

                            initializeTiledLayer(TilemapAPI, child, layer, cached.tileWidth, cached.tileHeight, cached.tilesets);
                            TilemapAPI.setOriginEntity(child, child);
                            if (gridType !== 0) {
                                TilemapAPI.setGridType(child, gridType);
                            }
                            if (usesStagger(gridType)) {
                                TilemapAPI.setHexParams(
                                    child, cached.hexSideLength ?? 0,
                                    cached.staggerAxis === 'x', cached.staggerIndex === 'even',
                                );
                            }

                            applyTiledLayerMetadata(TilemapAPI, child, cached, animatedLayers);

                            if ((cached.collisionTileIds?.length ?? 0) > 0 || (cached.tileShapes?.size ?? 0) > 0) {
                                this.derivedQueryTables_.set(child, {
                                    boxIds: new Set(cached.collisionTileIds ?? []),
                                    shapes: cached.tileShapes ?? new Map(),
                                });
                            }

                            children.push(child);
                            initializedLayers.add(child);
                            this.derivedLayers_.add(child);
                            appliedCellSize.set(child, { x: cached.tileWidth, y: cached.tileHeight });
                            if (cached.collisionTileIds?.length) nativeCollisionIds.set(child, cached.collisionTileIds);
                            if (cached.tileShapes?.size) nativeTileShapes.set(child, cached.tileShapes);
                            const layerData = world.get(child, TilemapLayer);
                            const layerLayout = readLayerGridLayout(layerData);
                            const generation = TilemapAPI.getGeneration(child);
                            appliedGrid.set(child, { layout: layerLayout, generation });
                            this.syncLayerCollision_(world, child, layerData, pixelsPerUnit, playMode, generation, layerLayout);
                        }

                        // Tile objects become Sprites. A diagonal flip is an extra 90° CW quad
                        // rotation with the flip axes exchanged and the size swapped, so the quad
                        // still fills the authored box. Pixel-verified against Tiled.
                        for (const group of cached.objectGroups ?? []) {
                            if (group.visible === false) continue;
                            // A `collision` group's shapes are solid; every other group's are sensors.
                            const isCollision = isCollisionObjectGroup(group);
                            for (const obj of group.objects) {
                                if (obj.visible === false) continue;
                                // Points become Markers and shapes become Regions, so imported and
                                // hand-authored objects share one `Query(Marker)` surface.
                                if (obj.gid === undefined) {
                                    if (obj.shape === 'point') {
                                        const props: Record<string, string> = {};
                                        for (const [k, v] of obj.properties) props[k] = String(v);
                                        const markerChild = world.spawn(obj.name || `Marker_${obj.id}`);
                                        world.insert(markerChild, Transform, { position: { x: obj.x, y: -obj.y, z: 0 } });
                                        world.insert(markerChild, Marker, { type: obj.type || '', properties: props });
                                        world.insert(markerChild, RuntimeOnly, {});
                                        world.setParent(markerChild, entity);
                                        children.push(markerChild);
                                    } else {
                                        const region = spawnObjectRegion(world, obj, entity, pixelsPerUnit, !isCollision);
                                        if (region != null) children.push(region);
                                    }
                                    continue;
                                }
                                const dec = decodeTiledGid(obj.gid);
                                // Resolve ownership before testing the texture, as tile layers do.
                                let ts: (typeof cached.tilesets)[number] | undefined;
                                for (const cand of cached.tilesets) {
                                    if (cand.firstId <= dec.globalId &&
                                        (!ts || cand.firstId > ts.firstId)) ts = cand;
                                }
                                if (!ts?.textureHandle) continue;
                                const localId = dec.globalId - ts.firstId;
                                const { columns: cols, rows, tileCount, margin, spacing, atlasSize } = ts;
                                if (cols <= 0 || rows <= 0 || !tiledLocalIdExists(localId, tileCount ?? cols * rows, ts.imageTileIds)) continue;
                                const col = localId % cols;
                                const row = Math.floor(localId / cols);
                                const { tileWidth, tileHeight } = cached;
                                const tw = atlasSize?.width ?? 2 * margin + cols * tileWidth + (cols - 1) * spacing;
                                const th = atlasSize?.height ?? 2 * margin + rows * tileHeight + (rows - 1) * spacing;
                                if (col >= atlasCells(tw, margin, tileWidth, spacing) || row >= atlasCells(th, margin, tileHeight, spacing)) continue;
                                // The same top-left pixel grid and half-texel inset as packed tile layers.
                                const u = (margin + col * (tileWidth + spacing) + 0.5) / tw;
                                const v = 1 - (margin + row * (tileHeight + spacing) + tileHeight - 0.5) / th;
                                const w = obj.width || tileWidth;
                                const h = obj.height || tileHeight;
                                // Tiled tile objects anchor bottom-left, y down, and rotate CW about
                                // that anchor; mirrors generateObjectCollision.
                                const rad = (obj.rotation || 0) * (Math.PI / 180);
                                const rc = Math.cos(rad), rs = Math.sin(rad);
                                const px = obj.x + (w / 2) * rc - (-h / 2) * rs;
                                const py = -(obj.y + (w / 2) * rs + (-h / 2) * rc);
                                // The box centre above uses the authored rotation only;
                                // D adds content rotation on top of it.
                                const quadRad = dec.flipD ? rad + Math.PI / 2 : rad;
                                const tileChild = world.spawn(obj.name || `TileObject_${obj.id}`);
                                world.insert(tileChild, Transform, quadRad !== 0
                                    ? { position: { x: px, y: py, z: 0 }, rotation: { w: Math.cos(-quadRad / 2), x: 0, y: 0, z: Math.sin(-quadRad / 2) } }
                                    : { position: { x: px, y: py, z: 0 } });
                                world.insert(tileChild, Sprite, {
                                    texture: ts.textureHandle,
                                    ...(group.spriteColor ? { color: group.spriteColor } : {}),
                                    size: dec.flipD ? { x: h, y: w } : { x: w, y: h },
                                    uvOffset: { x: u, y: v },
                                    uvScale: { x: (tileWidth - 1) / tw, y: (tileHeight - 1) / th },
                                    flipX: dec.flipD ? dec.flipV : dec.flipH,
                                    flipY: dec.flipD ? !dec.flipH : dec.flipV,
                                    layer: cached.layers.length,
                                });
                                world.insert(tileChild, RuntimeOnly, {});
                                world.setParent(tileChild, entity);
                                children.push(tileChild);
                            }
                        }
                        sourceLayerEntities.set(entity, children);
                        this.sourceDerivedFrom_.set(entity, cached);
                    }


                }

                for (const entity of [...sourceLayerEntities.keys()]) {
                    if (!world.valid(entity as Entity) || !world.has(entity as Entity, Tilemap)
                        || world.has(entity as Entity, TilemapLayer)) this.teardownDerived_(world, entity);
                }

            },
        };

        // Frame edits and fixed-step edits derive before physics. Animation
        // advances once per rendered frame, independently of catch-up steps.
        app.addSystemToSchedule(Schedule.First, tilemapSyncSystem);
        app.addSystemToSchedule(Schedule.FixedUpdate, {
            ...tilemapSyncSystem, _id: Symbol('TilemapPhysicsSyncSystem'), _name: 'TilemapPhysicsSyncSystem',
        }, { runBefore: ['CharacterController2DSystem', 'PhysicsStepSystem'], runIf: playModeOnly });
        app.addSystemToSchedule(Schedule.PreUpdate, {
            _id: Symbol('TilemapAnimationSystem'), _name: 'TilemapAnimationSystem', _params: [],
            _fn: () => {
                const dtMs = app.getResource(Time).delta * 1000;
                for (const key of animatedLayers) {
                    if (world.isEntityActive(key as Entity)) TilemapAPI.advanceAnimations(key, dtMs);
                }
            },
        });
    }

    private attachCollision_(world: World, owner: Entity, colliders: Entity[]): void {
        for (const collider of colliders) {
            if (!world.has(collider, RuntimeOnly)) world.insert(collider, RuntimeOnly, {});
            world.setParent(collider, owner);
        }
    }

    /** The native store has no way to forget a property, and an empty value reads the same as none. */
    private applyTileProperties_(tiles: TilemapToolkit, entity: number, next: Map<number, Record<string, string>>): void {
        for (const [tileId, props] of this.appliedTileProperties_.get(entity) ?? []) {
            for (const key of Object.keys(props)) if (next.get(tileId)?.[key] === undefined) tiles.setTileProperty(entity, tileId, key, '');
        }
        for (const [tileId, props] of next) for (const [key, value] of Object.entries(props)) tiles.setTileProperty(entity, tileId, key, value);
        if (next.size > 0) this.appliedTileProperties_.set(entity, next);
        else this.appliedTileProperties_.delete(entity);
    }

    private syncLayerCollision_(world: World, entity: Entity, layer: TilemapLayerData, ppu: number, playMode: boolean,
                                generation: number | undefined, layout: LayerGridLayout): void {
        if (!playMode || !this.toolkit_) return;
        const ids = this.nativeCollisionIds_.get(entity), shapes = this.nativeTileShapes_.get(entity);
        const outline = this.collisionOutlines_.has(entity) && layout.orientation === TilemapOrientation.Orthogonal;
        const hasBoxes = !!ids?.length, hasShapes = !!shapes?.size;
        const current = this.collisionEntities_.get(entity);
        if (!hasBoxes && !hasShapes) {
            this.clearLayerCollision_(world, entity);
            return;
        }
        const tiles = this.toolkit_;
        if (!tiles) return;
        const revision = tiles.getEditRevision(entity);
        const originX = layer.originOffset?.x ?? 0, originY = layer.originOffset?.y ?? 0;
        const previous = this.collisionInputs_.get(entity);
        const rebuild = !previous || previous.generation !== generation || previous.outline !== outline
            || previous.layout !== layout || previous.width !== layer.cellSize.x || previous.height !== layer.cellSize.y
            || previous.pixelsPerUnit !== ppu || previous.ids !== ids || previous.shapes !== shapes;
        const sameContent = previous && generation !== undefined && revision !== undefined
            && previous.generation === generation && previous.revision === revision;
        const moved = !!previous && (previous.originX !== originX || previous.originY !== originY);
        if (!rebuild && sameContent) {
            if (moved) {
                this.translateLayerColliders_(world, current, originX - previous.originX, originY - previous.originY);
                previous.originX = originX;
                previous.originY = originY;
            }
            return;
        }
        const retained = previous && generation !== undefined && previous.generation === generation
            && revision !== undefined && previous.revision !== undefined && revision >= previous.revision ? previous.native : null;
        const native = sameContent ? previous.native : tiles.readCollisionChunks(entity, retained);
        const oldChunks = this.collisionChunks_.get(entity);
        let chunks: DecodedChunk[];
        if (sameContent && oldChunks) {
            chunks = [...oldChunks.values()].map(value => value.chunk);
        } else if (native) {
            chunks = [...native.values()].filter(chunk => chunk.tiles.length > 0);
        } else {
            const blob = tiles.exportChunks(entity);
            if (!blob) {
                // Keep the last committed bodies through a failed read of the same grid.
                // A removed or replaced grid can no longer own those bodies.
                const replaced = previous?.generation !== undefined && generation !== undefined && previous.generation !== generation;
                if (replaced || !tiles.hasLayer(entity)) this.clearLayerCollision_(world, entity);
                return;
            }
            chunks = decodeTilemapChunks(blob);
        }
        if (rebuild) this.clearLayerCollision_(world, entity);
        else if (moved) this.translateLayerColliders_(world, current, originX - previous.originX, originY - previous.originY);
        const groups = this.collisionChunks_.get(entity) ?? new Map<string, { chunk: DecodedChunk; colliders: Map<string, Entity> }>();
        const all = this.collisionEntities_.get(entity) ?? new Set<Entity>();
        const remove = (collider: Entity) => { all.delete(collider); if (world.valid(collider)) world.despawn(collider); };
        const live = new Map<string, DecodedChunk>(chunks.map(chunk => [`${chunk.x},${chunk.y}`, chunk]));
        const dirty = new Set<string>();
        for (const [key, chunk] of live) {
            const old = groups.get(key);
            if (old && (old.chunk.tiles === chunk.tiles || old.chunk.tiles.length === chunk.tiles.length
                && old.chunk.tiles.every((value, index) => value === chunk.tiles[index]))) continue;
            dirty.add(key);
        }
        for (const key of groups.keys()) if (!live.has(key)) dirty.add(key);
        // Whether a chunk's edge tile is buried is the next chunk's answer too.
        if (outline) for (const key of [...dirty]) {
            const [x, y] = key.split(',').map(Number) as [number, number];
            dirty.add(`${x - 1},${y}`); dirty.add(`${x + 1},${y}`); dirty.add(`${x},${y - 1}`); dirty.add(`${x},${y + 1}`);
        }
        const boxIds = new Set(hasBoxes ? ids : []), richShapes = hasShapes ? shapes! : new Map<number, ResolvedTileCollision>();
        for (const key of dirty) {
            const chunk = live.get(key), old = groups.get(key);
            if (!chunk) {
                if (old) { for (const collider of old.colliders.values()) remove(collider); groups.delete(key); }
                continue;
            }
            const boxTiles = outline
                ? exposedCollisionTiles(chunk, boxIds, (cx, cy) => live.get(`${cx},${cy}`)?.tiles) : chunk.tiles;
            const plan = chunkColliderPlan(chunk, boxTiles, boxIds, richShapes, layer.cellSize.x, layer.cellSize.y, originX, originY, ppu, layout);
            const colliders = new Map<string, Entity>(), spawned: Entity[] = [];
            for (const [shape, collider] of old?.colliders ?? []) {
                if (plan.has(shape)) colliders.set(shape, collider); else remove(collider);
            }
            for (const [shape, spawn] of plan) {
                if (colliders.has(shape)) continue;
                const collider = spawn(world);
                colliders.set(shape, collider); spawned.push(collider); all.add(collider);
            }
            this.attachCollision_(world, entity, spawned);
            groups.set(key, { chunk, colliders });
        }
        this.collisionChunks_.set(entity, groups);
        this.collisionEntities_.set(entity, all);
        this.collisionInputs_.set(entity, { outline, generation, revision, layout, originX, originY,
            width: layer.cellSize.x, height: layer.cellSize.y, pixelsPerUnit: ppu, ids, shapes, native });
    }

    private translateLayerColliders_(world: World, colliders: Set<Entity> | undefined, dx: number, dy: number): void {
        if (!colliders) return;
        for (const collider of colliders) world.update(collider, Transform, value => {
            value.position.x += dx;
            value.position.y += dy;
        });
    }

    private clearLayerCollision_(world: { valid(e: Entity): boolean; despawn(e: Entity): void }, entity: number): void {
        for (const collider of this.collisionEntities_.get(entity) ?? []) if (world.valid(collider)) world.despawn(collider);
        this.collisionEntities_.delete(entity); this.collisionInputs_.delete(entity); this.collisionChunks_.delete(entity);
    }

    /** Drop one tilemap entity's derived children, colliders and bookkeeping, when its
     *  Tilemap component goes or its source stops being current. */
    private teardownDerived_(
        world: { valid(e: Entity): boolean; despawn(e: Entity): void },
        entity: number,
    ): void {
        for (const child of this.sourceLayerEntities_.get(entity) ?? []) {
            if (this.initializedLayers_.has(child)) {
                this.toolkit_?.destroyLayer(child);
                this.initializedLayers_.delete(child);
            }
            this.animatedLayers_.delete(child);
            this.derivedQueryTables_.delete(child);
            this.derivedLayers_.delete(child);
            this.nativeCollisionIds_.delete(child); this.nativeTileShapes_.delete(child);
            this.collisionEntities_.delete(child); this.collisionInputs_.delete(child);
            this.collisionChunks_.delete(child); this.collisionOutlines_.delete(child);
            this.appliedCellSize_.delete(child); this.appliedGrid_.delete(child);
            // An owner despawn cascades to its children; only a component
            // removal leaves them alive to clean up here.
            if (world.valid(child)) world.despawn(child);
        }
        this.sourceLayerEntities_.delete(entity);
        this.sourceDerivedFrom_.delete(entity);
    }

    /** The editor's push of a layer's changed `.estileset` refs, scoped to this app's world. */
    setLayerTilesets(entity: number, refs: readonly string[]): void {
        this.applyTilesetRefs_?.(entity, refs);
    }

    /**
     * Generate a layer's plain boxes for exposed tiles only, so digging deep leaves surface
     * colliders alone and solid ground costs no bodies. A body placed inside the ground is not
     * pushed out, since only the shell exists. Orthogonal layers only.
     */
    setCollisionOutline(entity: number, outline: boolean): void {
        if (outline) this.collisionOutlines_.add(entity);
        else this.collisionOutlines_.delete(entity);
    }

    resetLayers(): void {
        for (const entity of this.animatedLayers_) {
            if (!this.initializedLayers_.has(entity)) this.toolkit_?.destroyLayer(entity);
        }
        for (const entity of this.initializedLayers_) {
            this.toolkit_?.destroyLayer(entity);
        }
        this.initializedLayers_.clear();
        this.appliedCellSize_.clear();
        this.appliedGrid_.clear();
        this.animatedLayers_.clear();
        this.sourceLayerEntities_.clear();
        this.derivedLayers_.clear();
        this.sourceDerivedFrom_.clear();
        // Collider entities die with the world; only the bookkeeping is dropped.
        this.collisionEntities_.clear();
        this.collisionInputs_.clear();
        this.collisionChunks_.clear();
        this.collisionOutlines_.clear();
        this.appliedTileProperties_.clear();
        this.nativeCollisionIds_.clear();
        this.nativeTileShapes_.clear();
        this.tilesetRefs_.clear();
        this.liveResolved_.clear();
        this.lazyTilesetLoads_.reset();
        this.derivedQueryTables_.clear();
        this.queryTableCache_.clear();
    }

    dispose(): void {
        this.resetLayers();
        this.stopTrackingDespawn_?.();
        this.stopTrackingDespawn_ = null;
        this.stopTrackingLayerRemoval_?.();
        this.stopTrackingLayerRemoval_ = null;
        this.toolkit_ = null;
        this.unregisterCodec_?.();
        this.unregisterCodec_ = null;
        this.applyTilesetRefs_ = null;
        _bindTileCollisionLookup(null, this);
        shutdownTilemapAPI(this);
    }
}

/** @internal One per App, created by the plugin's build. */
export const TilemapRuntimeState = defineResource<TilemapRuntime>(null!, 'TilemapRuntime');

/** Installs the tilemap runtime into an app. Stateless: several apps share this singleton. */
export class TilemapPlugin implements Plugin {
    name = 'tilemap';
    /** Layers to sync, animate and give colliders; the frame after the last one goes still tears them down. */
    readonly activeWhen = [TilemapLayer, Tilemap];

    build(app: App): void {
        const runtime = new TilemapRuntime();
        app.insertResource(TilemapRuntimeState, runtime);
        runtime.install(app);
    }

    cleanup(app?: App): void {
        if (app?.hasResource(TilemapRuntimeState)) app.getResource(TilemapRuntimeState).dispose();
    }
}

export const tilemapPlugin = new TilemapPlugin();
