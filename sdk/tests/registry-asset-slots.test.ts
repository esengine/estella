// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    registry-asset-slots.test.ts
 * @brief   What a holder of a ref-bound asset owns: the slot, not an era.
 *
 * @details A component holding `clip = "walk.esanim"` asks the registry what
 *          that name means on every lookup, so it follows a republish without
 *          being told. Owning an era instead would put ownership one generation
 *          behind what is actually on screen the moment a hot update landed.
 */
import { describe, it, expect } from 'vitest';
import { RegistryAssetSlots, type RegistryAssetKind } from '../src/asset/registryAssets';
import { AssetScope, type AssetLease } from '../src/asset/AssetLease';
import { sceneImportBinding } from '../src/asset/manifestBinding';
import { reservePromise } from '../src/util/reservePromise';
import { PreparationFailure } from '../src/asset/dependencies';

/** A kind whose every era is a distinguishable object owning one dependency. */
function fixture() {
    const released: string[] = [];
    let era = 0;
    const kind: RegistryAssetKind<{ id: string }> = {
        prepare: async (path: string) => {
            const name = `${path}#${++era}`;
            const dependencies = new AssetScope();
            dependencies.add(fakeLease(`${name}:texture`, released));
            return { published: { name }, value: { id: path }, dependencies, edges: [] };
        },
    };
    return { released, kind };
}

function fakeLease(key: string, released: string[]): AssetLease {
    const lease: AssetLease = {
        key, generation: 1, value: null,
        release: () => released.push(key),
        retain: () => fakeLease(key, released),
    };
    return lease;
}

describe('retiring a slot with aliases', () => {
    it('resolves a scoped name by dependency depth and follows same-size ownership changes', async () => {
        const slots = new RegistryAssetSlots(), { kind } = fixture();
        const held = new AssetScope(), roots = new AssetScope();
        try {
            const first = held.add(await slots.acquire(kind, 'tileset', 'one', ['one'], undefined, ['ground']));
            const second = held.add(await slots.acquire(kind, 'tileset', 'two', ['two'], undefined, ['ground']));
            const direct = roots.add(first.retain()!);
            const parent = await slots.acquire({ prepare: async () => {
                const dependencies = new AssetScope();
                dependencies.add(second.retain()!);
                return { published: {}, value: {}, dependencies, edges: [] };
            } }, 'tilemap', 'map', ['map']);
            roots.add(parent);
            slots.publishSceneNames([second]);
            const lookup = () => slots.ownedSlot(roots, 'tileset', 'ground')?.published;
            expect(lookup()).toBe(slots.published('tileset', 'one'));
            roots.forget(direct);
            direct.release();
            roots.add(second.retain()!);
            expect(lookup()).toBe(slots.published('tileset', 'two'));
            roots.add(first.retain()!);
            expect(lookup()).toBe(slots.published('tileset', 'two'));
            slots.publishSceneNames([first]);
            expect(lookup()).toBe(slots.published('tileset', 'one'));
            const revision = slots.version('tileset');
            expect(await slots.republish(kind, 'tileset', 'two')).toBe(true);
            expect(slots.version('tileset')).toBeGreaterThan(revision);
            expect(slots.ownedSlot(held, 'tileset', 'ground')?.published).toBe(lookup());
        } finally { roots.releaseAll(); held.releaseAll(); }
        expect(slots.size).toBe(0);
    });

    it('refreshes each live sampler once, including a displaced default and a prepared version', async () => {
        const slots = new RegistryAssetSlots(), { kind } = fixture();
        const ref = 'walk', defaults = sceneImportBinding(ref, '[]'), pixel = sceneImportBinding(ref, 'pixel');
        const keys = () => [...slots.refreshKeys('anim-clip', ref, true)];
        const original = await slots.acquire(kind, 'anim-clip', ref, [ref]);
        const prepared = await slots.acquire(kind, 'anim-clip', pixel, [pixel], undefined, [ref]);
        expect(keys()).toEqual([ref, pixel]);
        slots.publishSceneNames([prepared]);
        expect(keys()).toEqual([pixel, defaults]);
        expect([...slots.refreshKeys('tileset', ref, true)]).toEqual([]);
        prepared.release();
        expect(keys()).toEqual([defaults]);
        original.release();
        expect(keys()).toEqual([]);
        const again = await slots.acquire(kind, 'anim-clip', pixel, [pixel], undefined, [ref]);
        slots.releaseAll();
        again.release();
        expect(keys()).toEqual([]);
    });

    it('invalidates a reader of a private tileset while keeping the scene alias private', async () => {
        const slots = new RegistryAssetSlots(), { kind } = fixture(), instance = new AssetScope();
        instance.add(await slots.acquire(kind, 'tileset', 'prefab-atlas', ['prefab-atlas'], undefined, ['ground']));
        expect(slots.version('tileset')).toBe(0);
        const before = slots.ownedSlot(instance, 'tileset', 'ground')?.published;
        expect(before).toBeDefined();
        await slots.republish(kind, 'tileset', 'prefab-atlas');
        expect(slots.ownedSlot(instance, 'tileset', 'ground')?.published).not.toBe(before);
        expect(slots.version('tileset')).toBe(1);
        expect(slots.published('tileset', 'ground')).toBeUndefined();
        instance.releaseAll();
        expect(slots.version('tileset')).toBe(2);
    });

    it('publishes only the committed dependencies when a controller refresh is in flight', async () => {
        const slots = new RegistryAssetSlots(), { kind } = fixture(), scene = new AssetScope();
        const started = reservePromise<void>(), resume = reservePromise<void>();
        const graph = (key: string, suspend = false): RegistryAssetKind<string> => ({
            async prepare(_path, owner) {
                const dependencies = new AssetScope();
                dependencies.add(await slots.acquire(kind, 'anim-clip', key, [key], owner, ['walk']));
                if (suspend) { started.resolve(); await resume.promise; }
                return { published: key, value: 'controller', dependencies, edges: [] };
            },
        });
        try {
            scene.add(await slots.acquire(graph('first'), 'controller', 'hero', ['hero']));
            slots.publishSceneNames(scene.leases());
            const before = slots.published('anim-clip', 'walk');
            const refresh = slots.republish(graph('next', true), 'controller', 'hero');
            await started.promise;
            slots.publishSceneNames(scene.leases());
            expect(slots.published('anim-clip', 'walk')).toBe(before);
            expect(slots.ownedSlot(scene, 'anim-clip', 'walk')?.published).toBe(before);
            resume.resolve();
            await expect(refresh).resolves.toBe(true);
            expect(slots.ownedSlot(scene, 'anim-clip', 'walk')?.published).toBe(slots.published('anim-clip', 'next'));
            expect(slots.ownedSlot(scene, 'anim-clip', 'walk')?.published).not.toBe(before);
        } finally { resume.resolve(); scene.releaseAll(); }
    });

    it('a populated scope index follows an alias reassigned outside the scope', async () => {
        const { kind } = fixture();
        const slots = new RegistryAssetSlots(), scope = new AssetScope();
        const old = scope.add(await slots.acquire(kind, 'avatar', 'a', ['a', 'hero']));
        const next = scope.add(await slots.acquire(kind, 'avatar', 'b', ['b']));
        const lookup = () => scope.bindingLease('avatar', 'hero', slots.slot('avatar', 'hero'));
        expect(lookup()).toBe(old);
        expect(lookup()).toBe(old);
        const foreign = new RegistryAssetSlots();
        const foreignLease = await foreign.acquire(kind, 'avatar', 'a', ['a', 'hero']);
        expect(scope.bindingLease('avatar', 'hero', foreign.slot('avatar', 'hero'))).toBeUndefined();
        foreignLease.release();
        const other = await slots.acquire(kind, 'avatar', 'b', ['b', 'hero']);
        expect(lookup()).toBe(next);
        other.release();
        scope.releaseAll();
        expect(lookup()).toBeUndefined();
    });

    it('a scene follows a reassigned alias and releasing its old holder leaves its new owner live', async () => {
        const { kind, released } = fixture();
        const slots = new RegistryAssetSlots(), scope = new AssetScope();
        const old = await slots.acquire(kind, 'avatar', 'a', ['a', '@uuid:rig']);
        const names = old.names;
        scope.add(old);
        const fresh = await slots.acquire(kind, 'avatar', 'b', ['b', '@uuid:rig']);
        scope.add(fresh);
        expect(names).toEqual(['a']);
        expect(scope.bindingLease('avatar', '@uuid:rig', slots.slot('avatar', '@uuid:rig'))).toBe(fresh);
        old.release();
        expect(slots.has('avatar', 'a')).toBe(false);
        expect(slots.published('avatar', '@uuid:rig')).toBe(slots.published('avatar', 'b'));
        scope.releaseAll();
        expect(slots.size).toBe(0);
        expect(released).toEqual(['a#1:texture', 'b#2:texture']);
    });

    it('can retain a slot by a surviving alias after its original name was reassigned', async () => {
        const { kind } = fixture(), slots = new RegistryAssetSlots();
        const held = await slots.acquire(kind, 'tilemap', 'a', ['a', 'still-a']);
        const next = await slots.acquire(kind, 'tilemap', 'b', ['b', 'a']);
        expect([...slots.refreshKeys('tilemap', 'still-a', false)]).toEqual(['still-a']);
        expect(slots.eras().map(era => era.path)).toEqual(['still-a', 'b']);
        const retained = held.retain()!;
        expect(retained).not.toBeNull();
        held.release();
        expect(slots.published('tilemap', 'still-a')).toEqual({ name: 'a#1' });
        retained.release();
        expect(slots.has('tilemap', 'still-a')).toBe(false);
        expect(slots.has('tilemap', 'a')).toBe(true);
        next.release();
    });

    it('realm teardown also releases a held slot whose last lookup was reassigned', async () => {
        const { kind, released } = fixture();
        const slots = new RegistryAssetSlots();
        const shadowed = await slots.acquire(kind, 'avatar', 'old', ['old']);
        const current = await slots.acquire(kind, 'avatar', 'next', ['next', 'old']);
        expect(slots.eras().map(era => era.path)).toEqual(['next']);
        expect(slots.publishedOf('avatar')).toEqual([slots.published('avatar', 'next')]);
        slots.releaseAll();
        expect(released).toEqual(['old#1:texture', 'next#2:texture']);
        shadowed.release();
        current.release();
        expect(released).toHaveLength(2);
    });

    it('releases the implicit key and keeps a retained alias live until the last owner leaves', async () => {
        const { kind } = fixture();
        const slots = new RegistryAssetSlots();
        const first = await slots.acquire(kind, 'tilemap', 'map', ['old-name']);
        const other = await slots.acquire(kind, 'tilemap', 'map', ['another-name', 'old-name']);
        first.release();
        expect(slots.published('tilemap', 'another-name')).toBe(slots.published('tilemap', 'map'));
        other.release();
        for (const name of ['map', 'old-name', 'another-name']) expect(slots.has('tilemap', name)).toBe(false);
    });
});

describe('publication versions', () => {
    it('changes only for published replacements and withdrawals of its own type', async () => {
        const slots = new RegistryAssetSlots(), { kind } = fixture();
        expect(slots.version('tileset')).toBe(0);
        const first = await slots.acquire(kind, 'tileset', 'atlas', ['atlas']);
        const second = await slots.acquire(kind, 'tileset', 'atlas', ['atlas']);
        expect(slots.version('tileset')).toBe(1);
        expect(slots.version('tilemap')).toBe(0);
        first.release(); expect(slots.version('tileset')).toBe(1);
        await slots.republish(kind, 'tileset', 'atlas');
        expect(slots.version('tileset')).toBe(2);
        second.release(); expect(slots.version('tileset')).toBe(3);
        const third = await slots.acquire(kind, 'tileset', 'atlas', ['atlas']);
        expect(slots.version('tileset')).toBe(4);
        slots.releaseAll(); expect(slots.version('tileset')).toBe(5);
        third.release(); expect(slots.version('tileset')).toBe(5);
    });

    it('does not change when a replacement fails', async () => {
        const slots = new RegistryAssetSlots(), { kind } = fixture();
        const held = await slots.acquire(kind, 'tileset', 'atlas', ['atlas']);
        const failed = { prepare: async () => { throw Error('missing'); } };
        await expect(slots.republish(failed, 'tileset', 'atlas')).rejects.toThrow('missing');
        expect(slots.version('tileset')).toBe(1);
        held.release();
    });
});

/** The same, with every preparation held open until the test lets it finish. */
function gated() {
    const released: string[] = [];
    const pending = new Map<number, () => void>();
    let era = 0;
    const kind: RegistryAssetKind<{ id: string }> = {
        prepare: async (path: string) => {
            const name = `${path}#${++era}`;
            await new Promise<void>((resolve) => pending.set(era, resolve));
            const dependencies = new AssetScope();
            dependencies.add(fakeLease(`${name}:texture`, released));
            return { published: { name }, value: { id: path }, dependencies, edges: [] };
        },
    };
    /** Let preparation `n` finish, once whatever starts it has had its turn. */
    const finish = async (n: number): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        pending.get(n)!();
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { released, kind, finish };
}

describe('a refresh publishes only if it is still the current one', () => {
    it('reclaims the remaining names of a displaced initial load without touching its replacement', async () => {
        const { kind, released, finish } = gated();
        const slots = new RegistryAssetSlots();
        const obsolete = slots.acquire(kind, 'avatar', 'a', ['a', 'old-alias']);
        const rejects = expect(obsolete).rejects.toThrow(/released while it was loading/);
        const replacement = slots.acquire(kind, 'avatar', 'b', ['b', 'a']);
        await finish(2);
        const owner = await replacement;
        await finish(1);
        await rejects;
        expect(slots.has('avatar', 'old-alias')).toBe(false);
        expect(slots.published('avatar', 'a')).toEqual({ name: 'b#2' });
        owner.release();
        expect(slots.size).toBe(0);
        expect(released).toEqual(['a#1:texture', 'b#2:texture']);
    });

    it('discards a refresh addressed to an alias that was reassigned during preparation', async () => {
        const { kind, released, finish } = gated();
        const slots = new RegistryAssetSlots();
        const original = slots.acquire(kind, 'avatar', 'first', ['first', 'rig']);
        await finish(1);
        const first = await original;
        const updating = slots.republish(kind, 'avatar', 'rig');
        const replacing = slots.acquire(kind, 'avatar', 'second', ['second', 'rig']);
        await finish(3);
        const second = await replacing;
        await finish(2);
        expect(await updating).toBe(false);
        expect(slots.published('avatar', 'first')).toEqual({ name: 'first#1' });
        expect(slots.published('avatar', 'rig')).toEqual({ name: 'second#3' });
        expect(released).toEqual(['first#2:texture']);
        first.release();
        second.release();
    });

    it('a waiting alias can change owners without releasing the initial load of its primary name', async () => {
        const { kind, released, finish } = gated();
        const slots = new RegistryAssetSlots();
        const primary = slots.acquire(kind, 'avatar', 'a', ['a', 'join']);
        const join = slots.acquire(kind, 'avatar', 'join', []);
        const rejected = expect(join).rejects.toThrow(/released while it was loading/);
        const replacement = slots.acquire(kind, 'avatar', 'b', ['b', 'join']);
        await finish(2);
        const b = await replacement;
        await finish(1);
        const a = await primary;
        await rejected;
        expect(released).toEqual([]);
        expect(slots.published('avatar', 'a')).toEqual({ name: 'a#1' });
        expect(slots.published('avatar', 'join')).toEqual({ name: 'b#2' });
        a.release();
        b.release();
        expect(released).toEqual(['a#1:texture', 'b#2:texture']);
    });

    it('a preparation that started earlier cannot land on top of a newer one', async () => {
        // Two updates in flight is what propagation makes ordinary: a change to
        // one texture re-prepares every parent that took it, twice in a row if
        // the file is saved twice. Whichever finishes last would win.
        const { released, kind, finish } = gated();
        const slots = new RegistryAssetSlots();
        const acquiring = slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        await finish(1);
        await acquiring;

        const older = slots.republish(kind, 'anim-clip', 'walk.esanim');
        const newer = slots.republish(kind, 'anim-clip', 'walk.esanim');
        await finish(3);
        expect(await newer).toBe(true);
        await finish(2);

        expect(await older, 'the stale preparation published itself').toBe(false);
        expect(slots.published('anim-clip', 'walk.esanim')).toEqual({ name: 'walk.esanim#3' });
        expect(released, 'the stale era kept what it had acquired')
            .toContain('walk.esanim#2:texture');
    });

    it('an acquire that lands after the realm let go has no owner to hand to', async () => {
        // Publishing it would put an era under a name the realm no longer keeps,
        // and hand a lease on it to a caller whose world is already gone. The
        // texture path answers a teardown-during-load the same way.
        const { released, kind, finish } = gated();
        const slots = new RegistryAssetSlots();
        const acquiring = slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        // Watched before the gate opens: the acquire rejects the moment the
        // preparation lands, and a rejection nobody is holding yet is an
        // unhandled one — which would then be indistinguishable from a real leak.
        const rejects = expect(acquiring).rejects.toThrow(/released while it was loading/);

        slots.releaseAll();
        await finish(1);

        await rejects;
        expect(released, 'the era nobody could own kept what it took')
            .toEqual(['walk.esanim#1:texture']);
        expect(slots.size).toBe(0);
    });

    it('a slot whose last holder left while it prepared stays gone', async () => {
        // Publishing into it would put an era under a name nothing resolves to
        // any more: no holder can ever release it, so nothing it took comes back.
        const { released, kind, finish } = gated();
        const slots = new RegistryAssetSlots();
        const acquiring = slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        await finish(1);
        const held = await acquiring;

        const refresh = slots.republish(kind, 'anim-clip', 'walk.esanim');
        held.release();
        await finish(2);

        expect(await refresh).toBe(false);
        expect(slots.size).toBe(0);
        expect(slots.published('anim-clip', 'walk.esanim')).toBeUndefined();
        expect(released).toEqual(['walk.esanim#1:texture', 'walk.esanim#2:texture']);
    });
});

describe('a ref-bound asset is owned as a slot', () => {
    it('the last holder takes the publication and its dependencies with it', async () => {
        // The permanent pin this replaces: nothing released a registry-backed
        // asset, so what it had baked in stayed loaded for the life of the app.
        const { released, kind } = fixture();
        const slots = new RegistryAssetSlots();

        const a = await slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        const b = await slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        expect(slots.size).toBe(1);
        expect(slots.published('anim-clip', 'walk.esanim')).toEqual({ name: 'walk.esanim#1' });

        a.release();
        expect(slots.published('anim-clip', 'walk.esanim'), 'published while B still holds it').toBeDefined();
        expect(released).toEqual([]);

        b.release();
        expect(slots.published('anim-clip', 'walk.esanim'), 'the last holder left it published').toBeUndefined();
        expect(released).toEqual(['walk.esanim#1:texture']);
        expect(slots.size).toBe(0);
    });

    it('a republish swaps what every name resolves to, and retires only the old era', async () => {
        const { released, kind } = fixture();
        const slots = new RegistryAssetSlots();
        const held = await slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim', 'assets/walk.esanim']);

        expect(await slots.republish(kind, 'anim-clip', 'assets/walk.esanim')).toBe(true);
        // Both names, one slot, one era.
        expect(slots.published('anim-clip', 'walk.esanim')).toEqual({ name: 'walk.esanim#2' });
        expect(slots.published('anim-clip', 'assets/walk.esanim')).toEqual({ name: 'walk.esanim#2' });
        expect(released, 'the era it replaced gave back what it held').toEqual(['walk.esanim#1:texture']);

        // The holder never named an era, so it holds the slot exactly as before.
        held.release();
        expect(slots.size).toBe(0);
        expect(released).toEqual(['walk.esanim#1:texture', 'walk.esanim#2:texture']);
    });

    it('a retiring era cannot unpublish the era that replaced it', async () => {
        // The bug a per-loader `unregister(path)` on unload would have written:
        // gen1's cleanup deleting the entry gen2 had just published under the
        // same name. Publication is the slot's, so an era has no way to.
        const { kind } = fixture();
        const slots = new RegistryAssetSlots();
        const first = await slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        const second = await slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        await slots.republish(kind, 'anim-clip', 'walk.esanim');

        first.release();
        expect(slots.published('anim-clip', 'walk.esanim'), 'gen1 leaving took gen2 out').toEqual({ name: 'walk.esanim#2' });
        second.release();
        expect(slots.published('anim-clip', 'walk.esanim')).toBeUndefined();
    });

    it('every alias resolves to one slot, not to a copy of the object', async () => {
        const { kind } = fixture();
        const slots = new RegistryAssetSlots();
        await slots.acquire(kind, 'anim-clip', 'http://cdn/walk.esanim',
            ['http://cdn/walk.esanim', 'assets/walk.esanim', '@uuid:1']);

        expect(slots.size, 'three names, one asset').toBe(1);
        const published = slots.published('anim-clip', 'http://cdn/walk.esanim');
        expect(slots.published('anim-clip', 'assets/walk.esanim')).toBe(published);
        expect(slots.published('anim-clip', '@uuid:1')).toBe(published);

        await slots.republish(kind, 'anim-clip', '@uuid:1');
        const next = slots.published('anim-clip', '@uuid:1');
        expect(next).not.toBe(published);
        // The stale-alias split brain: one name still answering with the old era.
        expect(slots.published('anim-clip', 'assets/walk.esanim')).toBe(next);
        expect(slots.published('anim-clip', 'http://cdn/walk.esanim')).toBe(next);
    });

    it('a failed republish leaves the holders exactly what they had', async () => {
        const { released, kind } = fixture();
        const slots = new RegistryAssetSlots();
        const held = await slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        const broken = { ...kind, prepare: async () => { throw new Error('no bytes'); } };

        await expect(slots.republish(broken, 'anim-clip', 'walk.esanim')).rejects.toThrow('no bytes');
        expect(slots.published('anim-clip', 'walk.esanim')).toEqual({ name: 'walk.esanim#1' });
        expect(released, 'it gave back what a failed update never replaced').toEqual([]);

        // And the slot still knows WHICH era it is holding: a failure that left
        // it with none would strand that era's dependencies at the last release.
        held.release();
        expect(released).toEqual(['walk.esanim#1:texture']);
    });

    it('a retained claim is on the same slot, and the last one still ends it', async () => {
        const { kind } = fixture();
        const slots = new RegistryAssetSlots();
        const scene = await slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']);
        const entity = scene.retain()!;
        expect(entity.generation).toBe(scene.generation);   // the same slot

        scene.release();
        expect(slots.published('anim-clip', 'walk.esanim'), 'the entity still uses it').toBeDefined();
        entity.release();
        expect(slots.published('anim-clip', 'walk.esanim')).toBeUndefined();
    });

    it('watches reads from a rejected refresh until a successful refresh, ignoring superseded failures', async () => {
        const { kind } = fixture();
        const slots = new RegistryAssetSlots();
        const held = await slots.acquire(kind, 'timeline', 'intro', ['intro', 'assets/intro.estimeline']);
        const before = slots.published('timeline', 'intro');
        const pending = reservePromise<never>();
        try {
            const outdated = expect(slots.republish({ prepare: () => pending.promise }, 'timeline', 'intro'))
                .rejects.toThrow('older failure');
            await expect(slots.republish({ prepare: async () => {
                throw new PreparationFailure(new Error('missing document'), ['assets/intro.estimeline', 'current.json']);
            } }, 'timeline', 'intro')).rejects.toThrow('missing document');
            pending.reject(new PreparationFailure(new Error('older failure'), ['obsolete.json']));
            await outdated;

            expect(slots.published('timeline', 'intro')).toBe(before);
            expect(slots.dependenciesOf('timeline', 'intro')).toEqual([]);
            expect(slots.eras()[0]?.edges).toEqual([{ kind: 'source', path: 'current.json' }]);
            await slots.republish(kind, 'timeline', 'intro');
            expect(slots.eras()[0]?.edges).toEqual([]);
        } finally { held.release(); }
        expect(slots.eras()).toEqual([]);
    });

    it('one name under two asset types is two slots', async () => {
        // Lookup identity is (type, name). Bare names would have a project's own
        // registry-backed type share an entry with an engine one the moment they
        // answered to the same name — today only the extensions keep them apart.
        const { kind } = fixture();
        const slots = new RegistryAssetSlots();
        const clip = await slots.acquire(kind, 'anim-clip', 'same', ['same']);
        const timeline = await slots.acquire(kind, 'timeline', 'same', ['same']);

        expect(slots.size).toBe(2);
        expect(clip.generation).not.toBe(timeline.generation);
        expect(slots.published('anim-clip', 'same')).not.toBe(slots.published('timeline', 'same'));

        clip.release();
        expect(slots.published('anim-clip', 'same')).toBeUndefined();
        expect(slots.published('timeline', 'same'), 'one type took the other out').toBeDefined();
        timeline.release();
        expect(slots.size).toBe(0);
    });

    it('two acquires racing the first load publish one era, not two', async () => {
        const { released, kind } = fixture();
        const slots = new RegistryAssetSlots();
        const [a, b] = await Promise.all([
            slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']),
            slots.acquire(kind, 'anim-clip', 'walk.esanim', ['walk.esanim']),
        ]);
        expect(slots.published('anim-clip', 'walk.esanim')).toEqual({ name: 'walk.esanim#1' });
        expect(released, 'a second era was prepared and stranded').toEqual([]);
        a.release();
        b.release();
        expect(slots.size).toBe(0);
    });
});
