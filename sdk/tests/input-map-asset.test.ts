// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect, beforeEach } from 'vitest';
import { InputState } from '../src/input/input';
import { defineInputMap, loadInputMapAsset, parseInputMapAsset, Axis2D, Button, Keys2D, Key, Virtual } from '../src/input/inputMap';
import { AppContext, setDefaultContext } from '../src/ecs/context';

beforeEach(() => setDefaultContext(new AppContext()));

describe('.inputmap asset (data-driven input)', () => {
    it('round-trips through toAsset → JSON → loadInputMapAsset, preserving action types', () => {
        const Game = defineInputMap({
            Move: Axis2D(Keys2D('KeyW', 'KeyS', 'KeyA', 'KeyD')),
            Jump: Button(Key('Space')),
        });

        const asset = Game.toAsset();
        expect(asset.version).toBe(1);
        expect(asset.actions.Move.type).toBe('axis2d');
        expect(asset.actions.Jump.type).toBe('button');

        // The on-disk .inputmap shape, reloaded into a live map.
        const loaded = loadInputMapAsset(JSON.parse(JSON.stringify(asset)));

        const input = new InputState();
        input.keysDown.add('Space');
        input.keysDown.add('KeyD');
        loaded.evaluate(input);
        expect(loaded.down('Jump')).toBe(true);
        expect(loaded.axis2d('Move').x).toBeCloseTo(1); // KeyD → +x
    });

    it('exposes pointerOverUI for gameplay to gate on (UI-claimed input)', () => {
        const s = new InputState();
        expect(s.isPointerOverUI()).toBe(false);
        s.pointerOverUI = true; // set each frame by the UI interaction system
        expect(s.isPointerOverUI()).toBe(true);
    });

    it('loads legacy unversioned maps and preserves virtual controls', () => {
        const old = { actions: { Jump: Button(Virtual('touch-jump')) } };
        expect(parseInputMapAsset(old)).toEqual({ ...old, version: 1 });
        expect(old).not.toHaveProperty('version');
        const map = loadInputMapAsset(parseInputMapAsset(old));
        const input = new InputState();
        input.setVirtual('touch-jump', 1);
        map.evaluate(input);
        expect(map.down('Jump')).toBe(true);
    });

    it.each([
        ['actions object', null],
        ['version', { version: 2, actions: {} }],
        ['Jump', { version: 1, actions: { Jump: { type: 'button', bindings: [{ kind: 'virtual' }] } } }],
    ])('rejects malformed assets before registering input systems (%s)', (message, raw) => {
        expect(() => loadInputMapAsset(raw as Parameters<typeof loadInputMapAsset>[0])).toThrow(String(message));
    });
});
