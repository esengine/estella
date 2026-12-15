// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    screen-fade.ts
 * @brief   `ScreenFade`: the strongest one fades the whole screen on its own overlay canvas.
 */
import type { App } from '../../app/app';
import type { Color, Entity } from '../../types';
import { defineComponent, Canvas, Name, RuntimeOnly, Transform, registerComponent } from '../../ecs/component';
import { Schedule, defineSystem } from '../../ecs/system';
import { playModeOnly } from '../../ecs/env';
import { UINode } from './ui-node';
import { UIVisual } from './ui-visual';
import { percent } from './dimension';
import { UIPointerEvents, UIVisualType } from '../../wasm/wasm.generated';

export interface ScreenFadeData {
    /** How far the screen is faded, 0 (clear) to 1 (the colour). */
    amount: number;
    /** The colour faded to. */
    color: Color;
}

export const ScreenFade = defineComponent<ScreenFadeData>('ScreenFade', {
    amount: 0,
    color: { r: 0, g: 0, b: 0, a: 1 },
}, {
    fields: {
        amount: { min: 0, max: 1, step: 0.01, slider: true, tooltip: 'How far the screen is faded: 0 clear, 1 the colour. Key it on a timeline to fade.' },
        color: { tooltip: 'The colour the screen fades to.' },
    },
});

function fadeOpacity(fade: ScreenFadeData): number {
    return Math.min(1, Math.max(0, fade.amount)) * (fade.color.a ?? 1);
}

/** Choose the greatest visible opacity, keeping the first fade on a tie. */
export function strongestFade(fades: readonly ScreenFadeData[]): ScreenFadeData | null {
    let best: ScreenFadeData | null = null;
    let strongest = 0;
    for (const fade of fades) {
        const opacity = fadeOpacity(fade);
        if (opacity > strongest) {
            best = fade;
            strongest = opacity;
        }
    }
    return best && { amount: Math.min(1, best.amount), color: best.color };
}

/** @internal Composed once by UIPlugin: keeps the fade's canvas while any ScreenFade fades, in play. */
export function installScreenFade(app: App): () => void {
    registerComponent('ScreenFade', ScreenFade);
    const world = app.world;
    let overlay: Entity | null = null;
    const drop = () => {
        if (overlay !== null && world.valid(overlay)) world.despawn(overlay);
        overlay = null;
    };
    app.addSystemToSchedule(Schedule.PostUpdate, defineSystem([], () => {
        const fades: ScreenFadeData[] = [];
        for (const e of world.getEntitiesWithComponents([ScreenFade])) fades.push(world.get(e, ScreenFade));
        const fade = strongestFade(fades);
        if (!fade) { drop(); return; }
        const color = { r: fade.color.r, g: fade.color.g, b: fade.color.b, a: fadeOpacity(fade) };
        if (overlay === null || !world.valid(overlay)) {
            // Made last, so it is the last canvas drawn: over the game and its own UI.
            overlay = world.spawn('ScreenFade');
            world.insert(overlay, RuntimeOnly);
            world.insert(overlay, Name, { value: 'Screen Fade' });
            world.insert(overlay, Transform, {});
            world.insert(overlay, Canvas, {});
            world.insert(overlay, UINode, { width: percent(100), height: percent(100), pointerEvents: UIPointerEvents.None });
            world.insert(overlay, UIVisual, { visualType: UIVisualType.SolidColor, color });
            return;
        }
        const visual = world.get(overlay, UIVisual);
        const c = visual.color;
        if (c.r !== color.r || c.g !== color.g || c.b !== color.b || c.a !== color.a) world.set(overlay, UIVisual, { ...visual, color });
    }, { name: 'ScreenFadeSystem' }), { runIf: playModeOnly });
    return drop;
}
