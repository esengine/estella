// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    nativeChannel.ts
 * @brief   Call the app's own native code by name, and hear what it raises.
 *
 * The native side registers names (`NativeChannel.register` in Java,
 * `EstellaNativeChannel` in Objective-C); payloads are JSON. Without native code
 * `has` is false, `call` rejects and `on` never fires, so asking `has` first is portable.
 */
import { platformNativeChannel } from '../platform';

/** What a script can ask of the app's native code. */
export interface NativeChannelApi {
    /** Whether this platform has native code to reach at all. */
    readonly available: boolean;
    /** Whether a call to `method` would be answered. Cheap; ask before offering a feature. */
    has(method: string): boolean;
    /** Rejects when nothing answers to the name, or with the native side's reason. */
    call<T = unknown>(method: string, args?: unknown): Promise<T>;
    /** Hear every `event` the native side raises from now on. Returns the unsubscribe. */
    on<T = unknown>(event: string, handler: (data: T) => void): () => void;
}

export const NativeChannel: NativeChannelApi = {
    get available(): boolean {
        return platformNativeChannel() !== null;
    },
    has(method: string): boolean {
        return platformNativeChannel()?.has(method) ?? false;
    },
    call<T = unknown>(method: string, args?: unknown): Promise<T> {
        const channel = platformNativeChannel();
        if (!channel) {
            return Promise.reject(new Error(`native "${method}": this platform has no native code to call (check NativeChannel.has first)`));
        }
        return channel.call(method, args) as Promise<T>;
    },
    on<T = unknown>(event: string, handler: (data: T) => void): () => void {
        return platformNativeChannel()?.on(event, handler as (data: unknown) => void) ?? (() => {});
    },
};
