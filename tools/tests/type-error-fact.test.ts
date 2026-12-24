// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { describe, it, expect } from 'vitest';
// @ts-expect-error plain JS verifier helper
import { typeErrorFact } from '../lib/typeErrorFact.mjs';

function thrownBy(run: () => unknown): string {
    try {
        run();
    } catch (error) {
        return (error as Error).message;
    }
    throw new Error('nothing was thrown');
}

describe('one throw is one fact, whichever JS engine words it', () => {
    const missing = undefined as unknown as { at: number };
    const none = null as unknown as { at: number };

    it('reads what this engine really says', () => {
        expect(typeErrorFact(thrownBy(() => missing.at))).toBe("read 'at' of undefined");
        expect(typeErrorFact(thrownBy(() => none.at))).toBe("read 'at' of null");
        expect(typeErrorFact(thrownBy(() => { missing.at = 1; }))).toBe("set 'at' of undefined");
    });
    it('reads what QuickJS says as the same', () => {
        expect(typeErrorFact("cannot read property 'at' of undefined")).toBe("read 'at' of undefined");
        expect(typeErrorFact("cannot read property 'at' of null")).toBe("read 'at' of null");
        expect(typeErrorFact("cannot set property 'at' of undefined")).toBe("set 'at' of undefined");
    });
    it('keeps another field, another base, another error and no error apart', () => {
        const facts = [
            "cannot read property 'at' of undefined", "cannot read property 'to' of undefined",
            "cannot read property 'at' of null", "cannot set property 'at' of undefined", 'not a function', null,
        ].map(typeErrorFact);
        expect(new Set(facts).size).toBe(facts.length);
        expect(typeErrorFact(null)).toBeNull();
    });
});
