// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  personJob.ts
 * @brief A person's files as plain data in and out, so they run on the thread a model's bake does (modelJob.ts).
 */
import { personFiles, type PersonFiles, type PersonFilesInput } from './personFiles';

export interface PersonJob {
    kind: 'person';
    input: PersonFilesInput;
    /** The person's name, which its files begin with, and where in the project they will lie. */
    stem: string;
    assetDir: string;
    jobs?: number;
}

export type PersonJobReply =
    | ({ ok: true } & PersonFiles)
    /** `unavailable` says nothing was made because MakeHuman's template is not on this machine: the host's to fetch, not the caller's fault. */
    | { ok: false; error: string; unavailable?: true };

export async function runPersonJob(job: PersonJob): Promise<PersonJobReply> {
    try {
        return { ok: true, ...(await personFiles(job.input, job.stem, { assetDir: job.assetDir, jobs: job.jobs })) };
    } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        return { ok: false, error, ...(error.includes('needs MakeHuman\'s data') ? { unavailable: true as const } : {}) };
    }
}
