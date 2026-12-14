// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/core/visibility.ts
 * @brief   `shown` / `hidden` events when a UI node enters or leaves the screen, from the engine's resolved bit.
 * @details No scan unless something listens.
 */
import type { App, Plugin } from '../../app/app';
import { defineSystem, Schedule } from '../../ecs/system';
import { Res } from '../../ecs/resource';
import { playModeOnly } from '../../ecs/env';
import { PluginName, SystemLabel } from '../../ecs/systemLabels';
import type { Entity } from '../../types';
import type { CppRegistry } from '../../wasm';
import { engineApi } from '../../ecs/bridge/engineApi';
import { UIEvents, UIEventQueue, UIEventType } from './events';
import { UINode } from './ui-node';

export class UIVisibilityPlugin implements Plugin {
    name = PluginName.UIVisibility;
    dependencies = [PluginName.UIInteraction]; // for the shared UIEvents resource

    build(app: App): void {
        const world = app.world;
        const engine = engineApi(app);
        const registry = engine ? (world.getCppRegistry() as CppRegistry) : undefined;

        // The layout plugin enables this too; asking again is how this plugin stays
        // correct without depending on it having been built first.
        world.enableChangeTracking(UINode);
        world.enableIncarnationTracking(UINode);

        /** Last known on-screen state, so a change can be told from a steady value. */
        const seen = new Map<Entity, { shown: boolean; incarnation: number }>();
        /** Watermarks for the two O(1) gates; -1 ⇒ the next frame scans regardless. */
        let scannedTick = -1;
        let scannedVersion = -1;

        world.onDespawn((entity: Entity) => { seen.delete(entity); });

        app.addSystemToSchedule(Schedule.Update, defineSystem(
            [Res(UIEvents)],
            (events: UIEventQueue) => {
                const wanted = events.hasListenersFor(UIEventType.Shown)
                    || events.hasListenersFor(UIEventType.Hidden);
                if (!wanted) {
                    // Drop the baseline too: whoever subscribes next starts from what
                    // is on screen THEN, rather than being told about a change that
                    // happened while nobody was asking.
                    if (seen.size > 0) seen.clear();
                    scannedTick = -1;
                    scannedVersion = -1;
                    return;
                }
                if (!engine?.getUINodeHiddenInTree || !registry) return;

                // The bit changes only when the layout sees a structural change or a UINode edit, so the structural version and
                // change tick cover it.
                const version = world.getWorldVersion();
                const moved = version !== scannedVersion
                    || world.anyChangedSince(UINode, scannedTick);
                if (!moved) return;
                scannedVersion = version;
                // The previous tick: the check is exclusive and a late layout write can still land this frame.
                scannedTick = world.getWorldTick() - 1;

                const nodes = world.getEntitiesWithComponents([UINode]);
                for (const entity of nodes) {
                    const shown = !engine.getUINodeHiddenInTree(registry, entity);
                    const incarnation = world.getComponentIncarnation(entity, UINode);
                    const before = seen.get(entity);
                    if (!before || before.incarnation !== incarnation) {
                        seen.set(entity, { shown, incarnation });
                        continue;
                    }
                    // The first look only records, so a node not yet laid out does not announce a spurious `hidden`.
                    if (before.shown === shown) continue;
                    before.shown = shown;
                    events.emit(entity, shown ? UIEventType.Shown : UIEventType.Hidden);
                }
                // All live nodes now have entries. Only a removed component can
                // make this map larger; ordinary scans need no second traversal.
                if (seen.size > nodes.length) {
                    for (const entity of seen.keys()) {
                        if (!world.has(entity, UINode)) seen.delete(entity);
                    }
                }
            },
            { name: 'UIVisibilityEventSystem' },
        ), { runAfter: [SystemLabel.UILayout], runIf: playModeOnly });
    }
}

export const uiVisibilityPlugin = new UIVisibilityPlugin();
