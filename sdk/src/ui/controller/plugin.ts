// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/controller/plugin.ts
 * @brief   UIControllerPlugin: driver after hit-test, then gear apply in the same frame.
 */
import type { App, Plugin } from '../../app/app';
import { Schedule } from '../../ecs/system';
import { SystemLabel } from '../../ecs/systemLabels';
import { createGearApplySystem, createInteractionControllerDriverSystem } from './gear-apply';
import { ensureControllerAiRegistrations } from './ai-builtins';
import { UIController } from './ui-controller';
import { UIGear } from './ui-gear';

export class UIControllerPlugin implements Plugin {
    name = 'uiController';
    readonly profileDomain = 'ui';

    build(app: App): void {
        // Register the `.esfsm`/`.esbt` → controller glue (idempotent) so a
        // data-driven state machine can drive `ui.setPage`.
        ensureControllerAiRegistrations();

        app.addSystemToSchedule(
            Schedule.Update,
            createInteractionControllerDriverSystem(app.world),
            { runAfter: [SystemLabel.UIInteraction], activeWhen: [UIController] },
        );
        app.addSystemToSchedule(
            Schedule.Update,
            createGearApplySystem(app.world),
            { runAfter: ['InteractionControllerDriverSystem'], activeWhen: [UIGear] },
        );
    }
}

export const uiControllerPlugin = new UIControllerPlugin();
