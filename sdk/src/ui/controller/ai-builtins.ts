// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ui/controller/ai-builtins.ts
 * @brief   Registers `ui.setPage` so `.esfsm` / `.esbt` can switch controller pages; ui depends on ai, not the
 *          reverse.
 */
import { aiRegistry } from '../../ai/fsm/AiContext';
import { setControllerPage } from './ui-controller';
import { UINode } from '../core/ui-node';
import { UIDisplay } from '../../wasm/wasm.generated';

/**
 * Idempotently register the UI AI glue. `ui.setPage` takes an arg `"controller:page"`
 * and switches the nearest controller of that name (self → ancestors) to the page,
 * guarding unknown controllers/pages (a no-op, same as {@link setControllerPage}).
 * Called when the controller plugin builds (and re-called after an aiRegistry clear).
 */
export function ensureControllerAiRegistrations(): void {
    ensureVisibilityAction();
    if (aiRegistry.hasAction('ui.setPage')) return;
    aiRegistry.registerAction('ui.setPage', {
        // Two declared halves give the editor two dropdowns; the stored "controller:page" string is unchanged.
        params: [
            { name: 'controller', type: 'enum', optionsSource: 'uiController' },
            { name: 'page', type: 'enum', optionsSource: 'uiControllerPage' },
        ],
        run: (ctx, _bb, _arg, params) => {
            const controller = params?.controller;
            const page = params?.page;
            if (typeof controller !== 'string' || typeof page !== 'string' || !controller || !page) return;
            setControllerPage(ctx.world, ctx.entity, controller, page);
        },
    });
}

/** Show or hide through `UINode.display`, which layout and rendering honour; `Disabled` is not read by rendering. */
function ensureVisibilityAction(): void {
    if (aiRegistry.hasAction('ui.setVisible')) return;
    aiRegistry.registerAction('ui.setVisible', {
        params: [{ name: 'visible', type: 'bool' }],
        run: (ctx, _bb, _arg, params) => {
            if (!ctx.has(UINode)) return;
            const visible = params?.visible === true;
            const node = ctx.get(UINode);
            const next = visible ? UIDisplay.Flex : UIDisplay.None;
            if (node.display === next) return;
            node.display = next;
            ctx.set(UINode, node);
        },
    });
}
