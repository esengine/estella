// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    DiagnosticsPlugin.ts
 * @brief   Installs the diagnostics resource and subscribes it to everything
 *          that already knew something had gone wrong.
 *
 * The bridge is a log handler: `app.onError` and its siblings are single-slot setters that belong to the game,
 * while the logger is a broadcast every engine error (system throws included) already goes through. Failures
 * outside the frame come from optional platform subscriptions, absent where a platform cannot signal them.
 */
import type { App, Plugin } from '../app/app';
import { Schedule, defineSystem } from '../ecs/system';
import { Time } from '../core-runtime';
import { log, LogLevel, type LogEntry, type LogHandler } from '../util/logger';
import {
    platformOnContextLost, platformOnMemoryWarning, platformOnUnhandledError,
} from '../platform';
import {
    DeviceLostReason, DeviceStatus, getDeviceLostReport, getDeviceStatus, reportDeviceLost,
} from '../render/renderer';
import { Diagnostics, DiagnosticsAPI, type DiagnosticsOptions } from './Diagnostics';

export interface DiagnosticsPluginOptions extends DiagnosticsOptions {
    /**
     * `Error` by default: a warning is something the engine handled, and a report full of them buries the line
     * that matters. `Warn` is the useful widening when chasing a specific complaint.
     */
    captureLevel?: LogLevel;
}

class DiagnosticsLogHandler implements LogHandler {
    constructor(
        private readonly api_: DiagnosticsAPI,
        private readonly minLevel_: LogLevel,
    ) {}

    handle(entry: LogEntry): void {
        if (entry.level < this.minLevel_) return;
        this.api_.report({
            kind: 'engine',
            message: entry.message,
            source: entry.category,
            error: entry.data,
        });
    }
}

export class DiagnosticsPlugin implements Plugin {
    name = 'Diagnostics';
    readonly profileDomain = 'diagnostics';

    private unsubscribes_: (() => void)[] = [];
    private handler_: DiagnosticsLogHandler | null = null;

    constructor(private readonly options_: DiagnosticsPluginOptions = {}) {}

    build(app: App): void {
        const api = new DiagnosticsAPI(this.options_);
        app.insertResource(Diagnostics, api);

        this.handler_ = new DiagnosticsLogHandler(api, this.options_.captureLevel ?? LogLevel.Error);
        log.addHandler(this.handler_);

        // Shared by both loss paths so a single loss is reported once.
        let lastDeviceStatus: number = DeviceStatus.Live;
        const reportLoss = (fallback: string): void => {
            lastDeviceStatus = getDeviceStatus();
            api.report({ kind: 'context-lost', message: getDeviceLostReport() || fallback });
        };

        this.unsubscribes_.push(
            platformOnUnhandledError((error) => api.reportError('unhandled', error)),
            // The event names nothing. Handed to the engine first, it stops submission and comes back naming the
            // backend, GPU and driver recorded while they could still be asked.
            platformOnContextLost(() => {
                reportDeviceLost(DeviceLostReason.ContextLost,
                                 'The host reported the rendering context was lost');
                reportLoss('The rendering context was lost');
            }),
            // Reported, not acted on: the residency caches already trim themselves on it.
            platformOnMemoryWarning(() => api.report({
                kind: 'memory',
                message: 'The host warned that memory is running low',
            })),
        );

        app.addSystemToSchedule(Schedule.Last, defineSystem(
            [],
            () => {
                // The engine notices losses the page never hears about (a GL error check, a WebGPU callback
                // inside wasm).
                const status = getDeviceStatus();
                if (status !== lastDeviceStatus) {
                    lastDeviceStatus = status;
                    if (status !== DeviceStatus.Live) {
                        reportLoss('The GPU device was lost');
                    }
                }
                const time = app.getResource(Time);
                app.getResource(Diagnostics)?.tick(time?.delta ?? 0);
            },
            { name: 'DiagnosticsFlush' },
        ));
    }

    cleanup(app: App): void {
        for (const unsubscribe of this.unsubscribes_) {
            try {
                unsubscribe();
            } catch { /* a host that cannot unsubscribe is not worth failing shutdown over */ }
        }
        this.unsubscribes_ = [];
        if (this.handler_) {
            log.removeHandler(this.handler_);
            this.handler_ = null;
        }
        // A game closing is exactly when the report of why is worth having.
        app.getResource(Diagnostics)?.flush();
    }
}

export const diagnosticsPlugin = new DiagnosticsPlugin();
