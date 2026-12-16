import { describe, expect, it, vi } from 'vitest';
import { countedSource, Derived, readSource, tracked } from '../src/render/derivedState';
import {
    RenderOriginSource, SubmittedOriginSource, placeRenderOrigin, pushRenderOrigin, renderOrigin, resetRenderOrigin, setRenderOriginStep,
} from '../src/render/renderOrigin';
import { DeviceSource, Renderer } from '../src/render/renderer';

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
        const value = new Derived(() => { readSource(a); return ++made; }, release);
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
