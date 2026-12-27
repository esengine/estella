// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
import { expect, it } from 'vitest';
import { getSubmissionPeaks } from '../src/render/renderer';
import type { ESEngineModule } from '../src/wasm';

const engine = (submissionPeaks?: () => string) => ({ submissionPeaks }) as unknown as ESEngineModule;

it('reads the largest submissions the engine reports', () => {
    expect(getSubmissionPeaks(engine(() => '34\t16\t14\t29\t1798333821663\tshadow map\t12\t3\t14\t90\t1798333821700\t\t88'))).toEqual({
        submissions: 34,
        mostPasses: { passes: 16, draws: 14, binds: 29, at: 1798333821663, work: 'shadow map', workShare: 12 },
        mostBinds: { passes: 3, draws: 14, binds: 90, at: 1798333821700, work: '', workShare: 88 },
    });
});

it('has no answer before a device exists, or from an engine that does not count', () => {
    expect(getSubmissionPeaks(engine(() => ''))).toBeNull();
    expect(getSubmissionPeaks(engine())).toBeNull();
});
