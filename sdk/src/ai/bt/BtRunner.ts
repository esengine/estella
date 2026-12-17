// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    BtRunner.ts
 * @brief   The behavior-tree interpreter — pure and engine-free.
 *
 * Composites are reactive: each tick re-evaluates children from the start, so a higher-priority branch that just
 * became true preempts a lower-priority one that was Running. Only `wait` and `repeater` keep per-node state, keyed
 * by node path ("0.1.2").
 */

import type { Blackboard } from '../fsm/Blackboard';
import { invokeAction, type AiRegistry } from '../fsm/registry';
import { Status } from '../status';
import type { BtDefinition, BtNode } from './types';

interface NodeState {
    /** Repeater: completed iterations. */
    n?: number;
    elapsed?: number;
}

export type BtRunState = Map<string, NodeState>;

export function createBtRunState(): BtRunState {
    return new Map();
}

export function tickBt<Ctx>(
    def: BtDefinition,
    ctx: Ctx,
    bb: Blackboard,
    registry: AiRegistry<Ctx>,
    rs: BtRunState,
    dt: number,
): Status {
    return tickNode(def.root, '0', ctx, bb, registry, rs, dt);
}

function tickNode<Ctx>(
    node: BtNode, path: string, ctx: Ctx, bb: Blackboard,
    registry: AiRegistry<Ctx>, rs: BtRunState, dt: number,
): Status {
    switch (node.type) {
        case 'action': {
            const name = node.name ?? '';
            if (!registry.hasAction(name)) return Status.Failure;
            const r = invokeAction(registry, name, ctx, bb, { arg: node.arg, params: node.params });
            return r === undefined ? Status.Success : r;
        }
        case 'condition': {
            const fn = registry.getCondition(node.name ?? '');
            return fn && fn(ctx, bb) ? Status.Success : Status.Failure;
        }
        case 'inverter': {
            const s = tickOnly(node, path, ctx, bb, registry, rs, dt);
            if (s === Status.Running) return s;
            return s === Status.Success ? Status.Failure : Status.Success;
        }
        case 'succeeder': {
            const s = tickOnly(node, path, ctx, bb, registry, rs, dt);
            return s === Status.Running ? Status.Running : Status.Success;
        }
        case 'repeater': {
            const s = tickOnly(node, path, ctx, bb, registry, rs, dt);
            if (s === Status.Running) return Status.Running;
            const st = rs.get(path) ?? {};
            st.n = (st.n ?? 0) + 1;
            rs.set(path, st);
            const count = node.count ?? 0;
            if (count > 0 && st.n >= count) {
                rs.delete(path);
                return Status.Success;
            }
            return Status.Running;
        }
        case 'wait': {
            const st = rs.get(path) ?? {};
            st.elapsed = (st.elapsed ?? 0) + dt;
            rs.set(path, st);
            if (st.elapsed >= (node.seconds ?? 0)) {
                rs.delete(path);
                return Status.Success;
            }
            return Status.Running;
        }
        case 'sequence':
            return tickCompound(node, path, ctx, bb, registry, rs, dt, false);
        case 'selector':
            return tickCompound(node, path, ctx, bb, registry, rs, dt, true);
        case 'parallel':
            return tickParallel(node, path, ctx, bb, registry, rs, dt);
        default:
            return Status.Failure;
    }
}

function tickOnly<Ctx>(
    node: BtNode, path: string, ctx: Ctx, bb: Blackboard,
    registry: AiRegistry<Ctx>, rs: BtRunState, dt: number,
): Status {
    const child = node.children?.[0];
    if (!child) return Status.Failure;
    return tickNode(child, `${path}.0`, ctx, bb, registry, rs, dt);
}

/** Sequence fails on the first child Failure; a selector succeeds on the first child Success. */
function tickCompound<Ctx>(
    node: BtNode, path: string, ctx: Ctx, bb: Blackboard,
    registry: AiRegistry<Ctx>, rs: BtRunState, dt: number, isSelector: boolean,
): Status {
    const children = node.children ?? [];
    const stopStatus = isSelector ? Status.Success : Status.Failure;
    for (let i = 0; i < children.length; i++) {
        const s = tickNode(children[i], `${path}.${i}`, ctx, bb, registry, rs, dt);
        if (s === Status.Running) return Status.Running;
        if (s === stopStatus) return stopStatus;
    }
    return isSelector ? Status.Failure : Status.Success;
}

function tickParallel<Ctx>(
    node: BtNode, path: string, ctx: Ctx, bb: Blackboard,
    registry: AiRegistry<Ctx>, rs: BtRunState, dt: number,
): Status {
    const children = node.children ?? [];
    let successes = 0;
    let failures = 0;
    for (let i = 0; i < children.length; i++) {
        const s = tickNode(children[i], `${path}.${i}`, ctx, bb, registry, rs, dt);
        if (s === Status.Success) successes++;
        else if (s === Status.Failure) failures++;
    }
    if ((node.policy ?? 'all') === 'one') {
        if (successes > 0) return Status.Success;
        if (failures === children.length) return Status.Failure;
    } else {
        if (failures > 0) return Status.Failure;
        if (successes === children.length) return Status.Success;
    }
    return Status.Running;
}
