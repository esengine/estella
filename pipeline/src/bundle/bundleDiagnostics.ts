// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    bundleDiagnostics.ts
 * @brief   Turns a bundler's message into one someone can act on.
 *
 * esbuild's `Could not resolve "crypto"` does not say the game has no Node, which file asked, or what to use
 * instead. The built-in list comes from Node itself so a new built-in is never left unexplained.
 */
import { builtinModules } from 'node:module';

/** esbuild's `Message`, narrowed to what an explanation can use. */
export interface BundleMessage {
    text: string;
    location?: { file?: string } | null;
}

const BUILTINS = new Set(builtinModules);

const UNRESOLVED = /^Could not resolve "([^"]+)"/;

/** Whether a specifier names a Node built-in, in either spelling. */
export function isNodeBuiltin(specifier: string): boolean {
    const bare = specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier;
    // Subpaths are real (`node:fs/promises`), and the root is what identifies it.
    return BUILTINS.has(bare) || BUILTINS.has(bare.split('/')[0] ?? '');
}

/**
 * esbuild's message, plus what to do about it. Anything unrecognized passes through untouched: a wrong guess
 * appended to a real compile error costs more than the explanation is worth.
 */
export function explainBundleError(message: BundleMessage): string {
    const match = UNRESOLVED.exec(message.text);
    const specifier = match?.[1];
    if (!specifier || !isNodeBuiltin(specifier)) return message.text;

    const from = message.location?.file;
    // Under node_modules, a dependency reached for it: the fix is a different package or entry point.
    const viaDependency = !!from && /(^|[\\/])node_modules[\\/]/.test(from);

    const where = from ? ` (imported by ${from})` : '';
    const why = `"${specifier}" is a Node built-in, and a game does not run in Node — `
        + 'the web build runs in a browser, and a mini-game host has neither Node nor the DOM.';
    const how = viaDependency
        ? 'This came from a dependency, so the fix is on the package rather than in your code: '
            + 'many publish a browser-safe entry point (protobufjs/minimal, for one), and some ship a '
            + '"browser" field npm and esbuild will pick automatically. If it has neither, it cannot be '
            + 'bundled into a game.'
        : 'Use a web API instead (crypto.subtle, fetch, localStorage), or the engine\'s own equivalent — '
            + 'Assets for files, Storage for saved data — all of which work on every target.';
    return `${message.text}${where}. ${why} ${how}`;
}

export function explainBundleErrors(messages: readonly BundleMessage[]): string[] {
    return messages.map(explainBundleError);
}
