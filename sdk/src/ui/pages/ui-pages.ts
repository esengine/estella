// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui-pages.ts
 * @brief   Pages of a UI that exist only while someone wants them.
 *
 * A screen with a dozen pages, each a prefab of hundreds or thousands of entities, does not need all of them in the world at
 * once: the ones nobody has opened still cost the load their entities take to make, the memory they hold, and — hidden or not —
 * a share of every pass that walks the UI. `UIPages` keeps the pages as prefabs and makes one when it is first opened.
 *
 *   • A page is registered with the prefab it is made from, where it goes and what closing it does.
 *   • `open(id)` builds the page the first time (several callers asking at once share one build), switches it on, and answers a
 *     handle that finds the page's nodes by name — inside the page, so two pages may use the same name.
 *   • `close(id)` switches it off ("keep": the next open is instant) or takes its contents out of the world ("destroy": the
 *     memory comes back and the next open builds it again). Closing before the first build finishes cancels that open.
 *
 * Where a page goes is one of two things. A `parent` takes a new root added under it, last among its children. A `mount` is an
 * entity already in the scene: the page's contents are built under it, so the page keeps the place the mount has in the draw
 * order (a UI's overlays are above its screens because they come after them, and a page built later must not end up on top of
 * an overlay). The mount carries what the prefab's root would have carried; only the root's children are taken.
 */
import { Children, getComponent, Name, Parent } from '../../ecs/component';
import { mapEntityRefField } from '../../ecs/entityRefField';
import type { ChildrenData, NameData, ParentData } from '../../ecs/component';
import { isEntityActive, setEntityActive } from '../../ecs/entityUtils';
import { instantiatePrefabWithBindings } from '../../prefab';
import type { PrefabData, PrefabOverride } from '../../prefab';
import type { DeferredRecord } from '../../prefab/deferred';
import { deferredEntities, deferredRecord } from '../../scene/deferredInstances';
import { SceneLoadAttempt } from '../../scene/sceneLoadAttempt';
import type { World } from '../../ecs/world';
import { INVALID_ENTITY, type Entity } from '../../types';

import type { Assets } from '../../asset/Assets';

export interface PageDef {
    /** The prefab the page is made from: a path or `@uuid:` reference, whatever the asset system loads a prefab by. */
    prefab: string;
    /** An entity of the scene to build the page's contents under (see the file comment). One of `mount` and `parent` is needed. */
    mount?: Entity | (() => Entity);
    /** An entity to add the page's root under, last among its children. */
    parent?: Entity | (() => Entity);
    /** Overrides applied to the prefab as it is built, as a scene's prefab instance carries them. */
    overrides?: PrefabOverride[];
    /**
     * What closing does. `keep` (the default): the page stays built and is switched off, so opening it again costs nothing.
     * `destroy`: its contents are removed and the next open builds them again.
     */
    onClose?: 'keep' | 'destroy';
}

/** A built page: its root, and its nodes by name. */
export interface PageHandle {
    readonly id: string;
    /** The page's root: the mount, or the prefab's own root when the page was given a `parent`. */
    readonly root: Entity;
    /** The node called `name` inside this page, if there is one. */
    find(name: string): Entity | undefined;
    has(name: string): boolean;
    /** Every name in the page, for a caller that wires them all. */
    names(): IterableIterator<string>;
}

interface PageState {
    def: PageDef;
    deferred?: DeferredRecord;
    deferredLifetime?: symbol;
    handle: PageHandle | null;
    building: { abort: AbortController; promise: Promise<PageHandle> } | null;
    open: boolean;
}

const resolve = (at: Entity | (() => Entity)): Entity => (typeof at === 'function' ? at() : at);
type DeferredPage = { entity: Entity; name: string; record: DeferredRecord };

export class UIPages {
    private readonly pages_ = new Map<string, PageState>();
    private readonly builtListeners_: Array<(page: PageHandle) => void> = [];
    private readonly prefabs_ = new Map<string, Promise<PrefabData>>();
    private readonly mounts_ = new Map<Entity, string>();

    constructor(private readonly world_: World, private readonly assets_: Assets) {}

    register(id: string, def: PageDef): void {
        if (this.has(id)) throw new Error(`UIPages: page "${id}" is already registered`);
        if (def.mount === undefined && def.parent === undefined) throw new Error(`UIPages: page "${id}" needs a mount or a parent`);
        this.pages_.set(id, { def, handle: null, building: null, open: false });
    }

    has(id: string): boolean { return this.currentState_(id) !== undefined; }

    /**
     * Register a virtual instance of the scene (prefab/deferred.ts) as a page named after its root: the root is the mount, and the
     * prefab and overrides are the ones the instance was made from. Answers the page's id, or null when the entity is not a virtual
     * instance or is already registered.
     */
    registerDeferred(entity: Entity, onClose: PageDef['onClose'] = 'keep'): string | null {
        const page = this.deferredPage_(entity);
        if (!page) return null;
        this.installDeferred_(page, onClose);
        return page.name;
    }

    private deferredPage_(entity: Entity): DeferredPage | undefined {
        const record = deferredRecord(this.world_, entity);
        const registered = this.mounts_.get(entity);
        if (record === undefined || (registered !== undefined && this.has(registered))) return undefined;
        const name = this.world_.has(entity, Name) ? (this.world_.get(entity, Name) as NameData).value : '';
        if (name === '') throw new Error(`UIPages: a virtual instance needs a name to be a page (entity ${entity})`);
        return { entity, name, record };
    }

    private installDeferred_({ entity, name, record }: DeferredPage, onClose: PageDef['onClose']): void {
        this.register(name, { prefab: record.prefab, mount: entity, overrides: record.overrides, onClose });
        const state = this.state_(name);
        state.deferred = record;
        state.deferredLifetime = this.world_.entityLifetime;
        this.mounts_.set(entity, name);
    }

    private planDeferred_(entities: Iterable<Entity>): DeferredPage[] {
        const pages = new Map<string, DeferredPage>();
        for (const entity of entities) {
            const page = this.deferredPage_(entity);
            if (!page) continue;
            if (pages.has(page.name) || this.has(page.name)) throw new Error(`UIPages: page "${page.name}" is already registered`);
            pages.set(page.name, page);
        }
        return [...pages.values()];
    }

    /** Register every virtual instance of the world — or only those under `root` — that is not a page yet. Answers their ids. */
    registerDeferredAll(root?: Entity, onClose: PageDef['onClose'] = 'keep'): string[] {
        const entities = deferredEntities(this.world_);
        const pages = this.planDeferred_(root === undefined ? entities : entities.filter(entity => this.isUnder_(entity, root)));
        for (const page of pages) this.installDeferred_(page, onClose);
        return pages.map(page => page.name);
    }

    /** Whether the page has been built (and not destroyed since). */
    isBuilt(id: string): boolean { return this.state_(id).handle !== null; }

    /** Whether the page is open: built and switched on. */
    isOpen(id: string): boolean { return this.state_(id).open; }

    /** The page's handle, once it has been built. */
    page(id: string): PageHandle | null { return this.state_(id).handle; }

    /** Called each time a page is built, after its contents exist and before the `open` that asked for it answers: the place to wire it. */
    onBuilt(listener: (page: PageHandle) => void): () => void {
        this.builtListeners_.push(listener);
        return () => { const i = this.builtListeners_.indexOf(listener); if (i >= 0) this.builtListeners_.splice(i, 1); };
    }

    /** Fetch the page's prefab now, so that building it later is only making entities. */
    preload(id: string): Promise<void> {
        return this.prefab_(this.state_(id).def.prefab).then(() => undefined);
    }

    async open(id: string): Promise<PageHandle> {
        const state = this.state_(id);
        if (state.handle === null) {
            if (state.building === null) {
                const abort = new AbortController();
                const promise = this.build_(id, state, abort.signal).finally(() => {
                    if (state.building?.abort === abort) state.building = null;
                });
                state.building = { abort, promise };
            }
            return state.building.promise;
        }
        if (!state.open || !isEntityActive(this.world_, state.handle.root)) setEntityActive(this.world_, state.handle.root, true);
        state.open = true;
        return state.handle;
    }

    close(id: string): void {
        const state = this.state_(id);
        const building = state.building;
        state.building = null;
        building?.abort.abort();
        state.open = false;
        const handle = state.handle;
        if (handle === null) return;
        if (state.def.onClose === 'destroy') this.destroy_(state, handle);
        else if (this.world_.valid(handle.root)) setEntityActive(this.world_, handle.root, false);
    }

    private currentState_(id: string): PageState | undefined {
        const state = this.pages_.get(id);
        const mount = state?.def.mount;
        if (state?.deferred && typeof mount === 'number'
            && (state.deferredLifetime !== this.world_.entityLifetime || !this.world_.valid(mount))) {
            this.pages_.delete(id);
            this.mounts_.delete(mount);
            return undefined;
        }
        return state;
    }

    private state_(id: string): PageState {
        const state = this.currentState_(id);
        if (!state) throw new Error(`UIPages: no page "${id}"`);
        return state;
    }

    private assertPageCurrent_(id: string, state: PageState): void {
        if (this.currentState_(id) !== state) throw new Error(`UIPages: page "${id}" lost its mount`);
    }

    private prefab_(ref: string): Promise<PrefabData> {
        let p = this.prefabs_.get(ref);
        if (!p) {
            p = this.assets_.loadPrefab(ref).then((r) => r.data as PrefabData);
            p.catch(() => this.prefabs_.delete(ref));
            this.prefabs_.set(ref, p);
        }
        return p;
    }

    private async build_(id: string, state: PageState, signal: AbortSignal): Promise<PageHandle> {
        const { def } = state;
        const world = this.world_;
        const attempt = new SceneLoadAttempt(world, id, { signal });
        const prefab = await attempt.waitForShared(() => this.prefab_(def.prefab));
        this.assertPageCurrent_(id, state);
        const mount = def.mount === undefined ? undefined : resolve(def.mount);
        const made = await instantiatePrefabWithBindings(world, prefab, {
            attempt,
            assets: this.assets_,
            overrides: def.overrides,
            parent: def.mount === undefined ? resolve(def.parent!) : undefined,
        }, mount, state.deferred);
        const root = mount ?? made.root;
        let names: Map<string, Entity>;
        try {
            attempt.assertCurrent();
            this.assertPageCurrent_(id, state);
            if (mount !== undefined) {
                // The prefab's children move into the mount in authored order.
                const children = world.has(made.root, Children) ? [...(world.get(made.root, Children) as ChildrenData).entities] : [];
                for (const child of children) {
                    if (!world.trySetParent(child, mount)) throw new Error(`UIPages: page "${id}" could not attach to its mount`);
                }
            }
            const contents = this.pageContents_(root);
            names = contents.names;
            const nested = this.planDeferred_(deferredEntities(world, contents.members));
            // Check the full batch before changing the mount's links or installing any nested page.
            attempt.assertCurrent();
            this.assertPageCurrent_(id, state);
            made.restoreMountReferences?.();
            if (mount !== undefined) world.despawn(made.root);
            attempt.assertCurrent();
            this.assertPageCurrent_(id, state);
            for (const page of nested) this.installDeferred_(page, def.onClose);
        }
        catch (error) { attempt.discardEntities(); throw error; }
        const handle: PageHandle = {
            id, root,
            find: (name) => names.get(name),
            has: (name) => names.has(name),
            names: () => names.keys(),
        };
        state.handle = handle;
        setEntityActive(world, root, true);
        state.open = true;
        for (const listener of [...this.builtListeners_]) listener(handle);
        return handle;
    }

    private isUnder_(entity: Entity, root: Entity): boolean {
        const world = this.world_;
        let at = entity;
        for (let hops = 0; hops < 256 && world.valid(at); hops++) {
            if (at === root) return true;
            if (!world.has(at, Parent)) return false;
            at = (world.get(at, Parent) as ParentData).entity;
        }
        return false;
    }

    /** Names are only looked for inside the page, depth first; where one is used twice the first one wins. */
    private pageContents_(root: Entity): { names: Map<string, Entity>; members: Entity[] } {
        const world = this.world_, names = new Map<string, Entity>();
        const members: Entity[] = [];
        const walk = (entity: Entity): void => {
            members.push(entity);
            if (world.has(entity, Name)) {
                const name = (world.get(entity, Name) as NameData).value;
                if (name !== '' && !names.has(name)) names.set(name, entity);
            }
            if (world.has(entity, Children)) for (const child of (world.get(entity, Children) as ChildrenData).entities) walk(child);
        };
        walk(root);
        return { names, members };
    }

    private destroy_(state: PageState, handle: PageHandle): void {
        const world = this.world_;
        if (state.def.mount !== undefined) {
            // The mount belongs to the scene and stays, switched off like any closed page; what was built under it goes.
            const clearLinks = state.deferred && this.captureMountLinks_(handle.root);
            if (world.has(handle.root, Children)) for (const child of [...(world.get(handle.root, Children) as ChildrenData).entities]) world.despawn(child);
            clearLinks?.();
            setEntityActive(world, handle.root, false);
        } else if (world.valid(handle.root)) {
            world.despawn(handle.root);
        }
        state.handle = null;
    }

    /** Clear links on the surviving mount only when their live target was lost during teardown. */
    private captureMountLinks_(mount: Entity): () => void {
        const world = this.world_;
        const cleanup: Array<() => void> = [];
        for (const type of world.getComponentTypes(mount)) {
            const def = getComponent(type);
            if (!def?.entityFields.length || def === Children || def === Parent) continue;
            const data = world.get(mount, def) as Record<string, unknown>;
            for (const field of def.entityFields) {
                const value = data[field];
                const live: Entity[] = (Array.isArray(value) ? value : [value]).filter(ref => world.valid(ref));
                if (live.length) cleanup.push(() => {
                    const lost = new Set(live.filter(ref => !world.valid(ref)));
                    if (lost.size && world.has(mount, def)) world.update(mount, def, (draft: Record<string, unknown>) => {
                        draft[field] = mapEntityRefField(draft[field], ref => lost.has(ref as Entity) ? INVALID_ENTITY : ref);
                    });
                });
            }
        }
        return () => { for (const clear of cleanup) clear(); };
    }
}
