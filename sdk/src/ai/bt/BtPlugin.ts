// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    BtPlugin.ts
 * @brief   Ticks BehaviorTreeAgents against the shared runtime + registry.
 *
 * Per-entity blackboard and run state live in a closure Map so the component stays serializable. Tree leaves and
 * FSM actions are the same `aiRegistry` entries.
 */

import type { App, Plugin } from '../../app/app';
import type { Entity } from '../../types';
import type { World } from '../../ecs/world';
import { defineSystem, Schedule, GetWorld, type SystemTouches } from '../../ecs/system';
import { Res, Time, type TimeData } from '../../ecs/resource';
import { defineResource } from '../../ecs/resource';
import { Commands, type CommandsInstance } from '../../ecs/commands';
import { playModeOnly } from '../../ecs/env';
import type { AnyComponentDef, ComponentData } from '../../ecs/component';
import { Blackboard } from '../fsm/Blackboard';
import { aiRegistry, noInput, type AiContext } from '../fsm/AiContext';
import { Input, type InputState } from '../../input/input';
import { tickBt, createBtRunState, type BtRunState } from './BtRunner';
import { BehaviorTreeAgent, getBt, allBts } from './BehaviorTreeAgent';
import { appRegistryAsset, appRegistryAssets } from '../../asset/registryLookup';
import type { BtNode, BtDefinition } from './types';
import { TouchesBuilder, touchesOfLeaves, type LeafRef } from '../worldView';
import { ensureBuiltinAiRegistrations } from '../builtins';

interface BtAgentState {
    bb: Blackboard;
    rs: BtRunState;
    btKey: string | null;
    status: string;
}

/** The slice of `World` the BT step needs — lets tests inject a fake. */
export interface AiWorldView {
    getEntitiesWithComponents(components: readonly AnyComponentDef[]): readonly Entity[];
    get<C extends AnyComponentDef>(entity: Entity, component: C): ComponentData<C>;
    set<C extends AnyComponentDef>(entity: Entity, component: C, data: ComponentData<C>): void;
    has(entity: Entity, component: AnyComponentDef): boolean;
}

type MutableAiContext = { -readonly [K in keyof AiContext]: AiContext[K] };

/** Creates the blackboard if needed, so game code can seed data before the first tick. */
export function agentBtBlackboard(states: Map<Entity, BtAgentState>, entity: Entity): Blackboard {
    let st = states.get(entity);
    if (!st) {
        st = { bb: new Blackboard(), rs: createBtRunState(), btKey: null, status: '' };
        states.set(entity, st);
    }
    return st.bb;
}

export function stepBehaviorTrees(
    world: AiWorldView,
    commands: CommandsInstance,
    dt: number,
    states: Map<Entity, BtAgentState>,
    // A `.esbt` registers under its resolved path while the agent holds the authored ref; without a hit the raw
    // ref is tried as a `registerBt` name.
    resolveTree?: (ref: string) => BtDefinition | undefined,
    input: InputState = noInput(),
): void {
    if (dt <= 0) return;

    const ctx: MutableAiContext = {
        entity: 0 as Entity,
        dt,
        blackboard: null as unknown as Blackboard,
        input,
        world: world as unknown as World,
        commands,
        get: c => world.get(ctx.entity, c),
        set: (c, d) => world.set(ctx.entity, c, d),
        has: c => world.has(ctx.entity, c),
    };

    for (const entity of world.getEntitiesWithComponents([BehaviorTreeAgent])) {
        const agent = world.get(entity, BehaviorTreeAgent);
        if (!agent.bt) continue;
        const def = resolveTree?.(agent.bt) ?? getBt(agent.bt);
        if (!def) continue;

        let st = states.get(entity);
        if (!st) {
            st = { bb: new Blackboard(), rs: createBtRunState(), btKey: null, status: '' };
            states.set(entity, st);
        }
        if (st.btKey !== agent.bt) {
            st.rs = createBtRunState();
            st.btKey = agent.bt;
        }

        ctx.entity = entity;
        ctx.dt = dt;
        ctx.blackboard = st.bb;
        const status = tickBt(def, ctx, st.bb, aiRegistry, st.rs, dt);

        st.status = status;
        if (agent.status !== status) {
            agent.status = status;
            world.set(entity, BehaviorTreeAgent, agent);
        }
    }
}

export class BehaviorTrees {
    constructor(private states: Map<Entity, BtAgentState>) {}

    blackboard(entity: Entity): Blackboard {
        return agentBtBlackboard(this.states, entity);
    }

    status(entity: Entity): string | null {
        return this.states.get(entity)?.status ?? null;
    }
}

/** Pass `root`: orphans are never ticked, so they touch nothing. */
export function* btLeaves(node: BtNode): Iterable<LeafRef> {
    if (node.name && (node.type === 'action' || node.type === 'condition')) {
        yield { kind: node.type, name: node.name, input: { arg: node.arg, params: node.params } };
    }
    for (const child of node.children ?? []) yield* btLeaves(child);
}

/** The union over this app's trees (its realm's plus code-registered ones); per app because a schedule is. */
export function btTouches(app: App): SystemTouches {
    const builder = new TouchesBuilder().writing(BehaviorTreeAgent._name);
    const loaded = [...appRegistryAssets<BtDefinition>(app, 'behaviortree'), ...allBts()];
    for (const tree of loaded) touchesOfLeaves(aiRegistry, btLeaves(tree.root), builder);
    return builder.build();
}

export const AiBt = defineResource<BehaviorTrees>(null!, 'AiBt');

export class BtPlugin implements Plugin {
    name = 'bt';
    readonly activeWhen = [BehaviorTreeAgent];

    build(app: App): void {
        ensureBuiltinAiRegistrations();
        const states = new Map<Entity, BtAgentState>();
        app.world.onDespawn((entity: Entity) => states.delete(entity));
        app.insertResource(AiBt, new BehaviorTrees(states));

        const resolveTree = (ref: string): BtDefinition | undefined =>
            appRegistryAsset<BtDefinition>(app, 'behaviortree', ref);

        app.addSystemToSchedule(
            Schedule.Update,
            defineSystem(
                [Res(Time), Res(Input), Commands(), GetWorld()],
                (time: TimeData, input: InputState, commands: CommandsInstance, world) => {
                    stepBehaviorTrees(world as AiWorldView, commands, time.delta, states, resolveTree, input);
                },
                { name: 'BehaviorTreeSystem', touches: () => btTouches(app) },
            ),
            { runIf: playModeOnly },
        );
    }
}

export const btPlugin = new BtPlugin();
