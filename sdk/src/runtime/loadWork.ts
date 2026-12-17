// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
export interface LoadWorkProgress {
    done: number;
    total: number;
    label: string;
}

export interface LoadWork {
    readonly pending: boolean;
    run(onProgress?: (progress: LoadWorkProgress) => void): Promise<void>;
    release(): void;
}

const NONE: LoadWork = { pending: false, run: async () => undefined, release: () => undefined };

let current: LoadWork = NONE;

/** @experimental */
export function setLoadWork(work: LoadWork | null): void {
    current = work ?? NONE;
}

/**
 * What the package still has to bake on this device (models shipped as recipes) before its content can be shown. A game
 * may run it behind its own loading screen; otherwise it runs when that content is first loaded.
 * @experimental
 */
export function loadWork(): LoadWork {
    return current;
}
