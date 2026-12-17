// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    components.ts
 * @brief   The replication marker components.
 *
 * Which fields flow is declared per component, not on `Replicated`. `NetGhost`
 * lets local simulation skip proxies with Without(NetGhost) queries.
 */
import { defineComponent, defineTag } from '../../ecs/component';

export interface ReplicatedData {
    /** Stable network identity, allocated by the server (0 = unassigned). */
    netId: number;
    /** Owning connection id (0 = the server), for input and authority routing. */
    owner: number;
    /**
     * Which {@link registerReplicationArchetype} builder gives this entity's
     * ghosts their shape; empty means a bare ghost. Never replicated as a field:
     * it rides the spawn as protocol metadata, like `netId` and `owner`.
     */
    archetype: string;
}

export const Replicated = defineComponent<ReplicatedData>('Replicated', {
    netId: 0,
    owner: 0,
    archetype: '',
});

/** Client-side proxy of a server entity: state arrives over the wire. */
export const NetGhost = defineTag('NetGhost');

/**
 * Re-register after a project reload wipes the user-component registry; the
 * interned-by-name _id keeps old handles on the same storage. ReplicationPlugin.build
 * calls this, so any app built after a reset still serializes these.
 */
export function ensureReplicationComponentsRegistered(): void {
    defineComponent<ReplicatedData>('Replicated', { netId: 0, owner: 0, archetype: '' });
    defineTag('NetGhost');
}
