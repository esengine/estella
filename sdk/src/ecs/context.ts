// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    context.ts
 * @brief   Explicit application context replacing globalThis implicit coupling
 */
import type { AnyComponentDef } from './component';

/**
 * What an editor host attaches to: `registerComponent` on every definition, optional `on*` callbacks. Entities
 * are numeric handles, components named.
 */
export interface EditorBridge {
    registerComponent(name: string, defaults: Record<string, unknown>, isTag: boolean): void;

    /** Fired after an entity is created (optionally with a Name component). */
    onEntitySpawned?(entity: number, name?: string): void;

    /** Fired just before an entity is destroyed. Components are still attached. */
    onEntityDespawned?(entity: number): void;

    /** Fired when a component is first attached to an entity. */
    onComponentAdded?(entity: number, component: string): void;

    /** Fired when a component is detached from an entity. */
    onComponentRemoved?(entity: number, component: string): void;

    /** Fired when component data changes (insert with new data, set, or edit). */
    onComponentChanged?(entity: number, component: string): void;

    /** Fired when a parent link changes. `parent === null` means the entity was unparented. */
    onParentChanged?(child: number, parent: number | null): void;
}

export interface PendingSystemEntry {
    schedule: number;
    system: unknown;
}

export type WasmErrorHandler = (error: unknown, context: string) => void;

export interface WasmErrorState {
    handler: WasmErrorHandler | null;
    lastReportTime: number;
    suppressedCount: number;
}

/** Derived views track mutations made through the public Map as well as declarations. */
class ComponentRegistry extends Map<string, AnyComponentDef> {
    private revision_ = 0;
    private namesById_: ReadonlyMap<symbol, string> | undefined;

    get revision(): number { return this.revision_; }

    get namesById(): ReadonlyMap<symbol, string> {
        if (!this.namesById_) {
            const names = new Map<symbol, string>();
            for (const [name, def] of this) {
                // Several names can point to one component. The first registered name wins.
                if (!names.has(def._id)) names.set(def._id, name);
            }
            this.namesById_ = names;
        }
        return this.namesById_;
    }

    override set(name: string, def: AnyComponentDef): this {
        if (this.get(name) !== def) this.invalidate();
        return super.set(name, def);
    }

    override delete(name: string): boolean {
        const removed = super.delete(name);
        if (removed) this.invalidate();
        return removed;
    }

    override clear(): void {
        if (this.size) this.invalidate();
        super.clear();
    }

    private invalidate(): void {
        this.revision_++;
        this.namesById_ = undefined;
    }
}

export class AppContext {
    readonly componentRegistry = new ComponentRegistry();
    readonly pendingSystems: PendingSystemEntry[] = [];
    /** Plugins a project bundle installed at module level, drained with the
     *  systems: a bundle is imported before an App exists. */
    readonly pendingPlugins: unknown[] = [];
    editorBridge: EditorBridge | null = null;
    readonly wasmError: WasmErrorState = { handler: null, lastReportTime: 0, suppressedCount: 0 };

    /** `editorMode` (editor attached) and `playMode`, per context so isolated Apps have their own. */
    editorMode = false;
    playMode = false;

    /**
     * How many times the queues have been taken or cleared. What was declared into them belongs to the App that took them, so a declaration
     * made once for the context (a layer that is imported once) has to be queued again for the next App when this has moved.
     */
    queueEpoch = 0;

    /** @brief Drain all pending systems and clear the queue */
    drainPendingSystems(): PendingSystemEntry[] {
        const drained = this.pendingSystems.splice(0);
        this.queueEpoch++;
        return drained;
    }

    /** @brief Drain all pending plugins and clear the queue */
    drainPendingPlugins(): unknown[] {
        return this.pendingPlugins.splice(0);
    }

    /** @brief Reset all mutable state for a new session */
    reset(): void {
        this.queueEpoch++;
        this.pendingSystems.length = 0;
        this.pendingPlugins.length = 0;
        this.componentRegistry.clear();
        this.editorBridge = null;
        this.wasmError.handler = null;
        this.wasmError.lastReportTime = 0;
        this.wasmError.suppressedCount = 0;
        this.editorMode = false;
        this.playMode = false;
    }
}

/** The shared default context: isolated Apps must each call `setDefaultContext(new AppContext())`. */
let defaultContext_: AppContext | null = null;

export function getDefaultContext(): AppContext {
    if (!defaultContext_) defaultContext_ = new AppContext();
    return defaultContext_;
}

export function setDefaultContext(ctx: AppContext): void {
    defaultContext_ = ctx;
}
