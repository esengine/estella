import { describe, expect, it, vi } from 'vitest';
import { countedSource, Derived, readSource, Stamp, tracked } from '../src/render/derivedState';
import {
    RenderOriginSource, SubmittedOriginSource, placeRenderOrigin, pushRenderOrigin, renderOrigin, resetRenderOrigin, setRenderOriginStep,
} from '../src/render/renderOrigin';
import { Renderer } from '../src/render/renderer';
import { DeviceSource } from '../src/render/deviceSource';
import { textureRevision, textureSource } from '../src/render/textureSource';
import { initResourceManager, shutdownResourceManager } from '../src/wasm/resourceManager';
import type { CppResourceManager } from '../src/wasm';

describe('derived state', () => {
    it('records the sources read while state is made and goes stale when one moves', () => {
        const a = countedSource('a'), b = countedSource('b');
        const made = tracked(() => { readSource(a); return 1; });
        expect(made.inputs.reads(a)).toBe(true);
        expect(made.inputs.reads(b)).toBe(false);
        b.bump();
        expect(made.inputs.stale()).toBe(false);
        a.bump();
        expect(made.inputs.stale()).toBe(true);
        expect(made.inputs.changed()).toEqual(['a']);
    });

    it('reading outside any state records nothing', () => {
        const a = countedSource('a');
        expect(() => readSource(a)).not.toThrow();
    });

    it('state made from inner state depends on what the inner state read, made now or kept', () => {
        const a = countedSource('a');
        const inner = new Derived(() => { readSource(a); return 'inner'; });
        const first = tracked(() => inner.get());
        expect(first.inputs.reads(a)).toBe(true);
        // Kept, not made again: the outer state still learns the inner one's sources.
        const second = tracked(() => inner.get());
        expect(second.inputs.reads(a)).toBe(true);
    });

    it('a derived value is made again, releasing the old one, when a source or its key moves', () => {
        const a = countedSource('a');
        let made = 0;
        const release = vi.fn();
        const value = new Derived((_key: string) => { readSource(a); return ++made; }, release);
        expect(value.get('k')).toBe(1);
        expect(value.get('k')).toBe(1);
        a.bump();
        expect(value.stale()).toBe(true);
        expect(value.peek()).toBeUndefined();
        expect(value.get('k')).toBe(2);
        expect(release).toHaveBeenCalledWith(1);
        expect(value.get('other')).toBe(3);
        value.release();
        expect(release).toHaveBeenCalledWith(3);
        expect(value.inputs).toBeNull();
    });

    it('a stamp is current once taken and until what the work read moves', () => {
        const a = countedSource('a');
        const stamp = new Stamp();
        expect(stamp.current()).toBe(false);
        expect(stamp.take(() => { readSource(a); return 7; })).toBe(7);
        expect(stamp.current()).toBe(true);
        a.bump();
        expect(stamp.current()).toBe(false);
        expect(stamp.changed()).toEqual(['a']);
        stamp.takeSources(a);
        expect(stamp.current()).toBe(true);
        stamp.clear();
        expect(stamp.current()).toBe(false);
    });

    it('a stamp opened for an asynchronous load adds the sources it reads as it reads them', () => {
        const a = countedSource('a'), b = countedSource('b');
        const stamp = new Stamp();
        stamp.open();
        expect(stamp.current()).toBe(true);
        stamp.add(a);
        b.bump();
        expect(stamp.current()).toBe(true);
        stamp.add(b);
        a.bump();
        expect(stamp.current()).toBe(false);
    });

    it('a derived value hands its key to make, and a value that could not be made is asked for again', () => {
        const a = countedSource('a');
        let refuse = true;
        const made: number[] = [];
        const value = new Derived<number | null, number>((size) => {
            readSource(a);
            made.push(size);
            return refuse ? null : size * 2;
        });
        expect(value.get(4)).toBeNull();
        refuse = false;
        expect(value.get(4)).toBe(8);
        expect(value.get(4)).toBe(8);
        expect(made).toEqual([4, 4]);
        expect(value.get(5)).toBe(10);
    });

    it('a derived value releases only what it made', () => {
        const release = vi.fn();
        const value = new Derived<number | null>(() => null, release);
        value.get();
        value.release();
        expect(release).not.toHaveBeenCalled();
    });

    it('a texture is a source whose revision is the one the engine gives it, read when a key folds it in', () => {
        const revisions = new Map([[7, 3]]);
        initResourceManager({ getTextureRevision: (h: number) => revisions.get(h) ?? 0 } as unknown as CppResourceManager);
        try {
            const made = tracked(() => textureRevision(7));
            expect(made.value).toBe(3);
            expect(made.inputs.reads(textureSource(7))).toBe(true);
            expect(textureRevision(0)).toBe(0);
            revisions.set(7, 4);
            expect(made.inputs.stale()).toBe(true);
        } finally {
            shutdownResourceManager();
        }
    });

    it('renderOrigin() reads the origin, which moves only when the origin does', () => {
        resetRenderOrigin();
        setRenderOriginStep(1000);
        const made = tracked(() => renderOrigin().x);
        expect(made.inputs.reads(RenderOriginSource)).toBe(true);
        placeRenderOrigin(0, 0, 0);
        expect(made.inputs.stale()).toBe(false);
        placeRenderOrigin(4000, 0, 0);
        expect(made.inputs.stale()).toBe(true);
        resetRenderOrigin();
    });

    it('handing the origin to the renderer moves the submitted origin', () => {
        resetRenderOrigin();
        setRenderOriginStep(1000);
        const before = SubmittedOriginSource.revision();
        placeRenderOrigin(2000, 0, 0);
        pushRenderOrigin(() => {});
        expect(SubmittedOriginSource.revision()).not.toBe(before);
        const after = SubmittedOriginSource.revision();
        pushRenderOrigin(() => {});
        expect(SubmittedOriginSource.revision()).toBe(after);
        resetRenderOrigin();
    });

    it('creating a render target reads the device', () => {
        const made = tracked(() => Renderer.createRenderTarget(4, 4));
        expect(made.inputs.reads(DeviceSource)).toBe(true);
    });
});
