// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    protocol.ts
 * @brief   The replication wire contract, one dependency-free module both endpoints import.
 *
 * Control messages ride NetChannel events and requests; state frames ride the
 * binary channel {@link REPLICATION_CHANNEL} (layout in codec.ts). Version or
 * schema drift refuses the connection at handshake.
 */
import type { SceneComponentData } from '../../scene/scene';

/**
 * Bump whenever an endpoint of the previous version would read the wire and
 * build a different world (row header layout, spawn contents, hello meaning).
 */
export const REPLICATION_PROTOCOL_VERSION = 6;

/** NetChannel binary channel id the snapshot frames ride on. */
export const REPLICATION_CHANNEL = 1;

/** Control-plane message types (NetChannel event / request names). */
export const ReplMsg = {
    hello: 'repl:hello',
    spawn: 'repl:spawn',
    despawn: 'repl:despawn',
    componentRemove: 'repl:crm',
    input: 'repl:input',
    ack: 'repl:ack',
    closed: 'repl:closed',
    message: 'repl:msg',
} as const;

/**
 * A game's own message between a client and its server, beside the state
 * stream: chat, a notice, a request the state does not carry. `type` is the
 * game's; `data` is any JSON. Delivered once, in order with the rest of the
 * connection's control messages, at most once across a reconnect.
 */
export interface ReplGameMsg {
    type: string;
    data?: unknown;
}

/**
 * One component's replication schema, as exchanged for handshake comparison.
 * `shapes` is parallel to `fields`: each field's wire shape as a canonical
 * signature. Names alone do not pin the byte layout — `0` against `false`
 * agrees on the name and writes 4 bytes against 1.
 */
export interface ReplComponentSchema {
    name: string;
    fields: string[];
    shapes: string[];
}

export interface ReplHelloRequest {
    protocolVersion: number;
    /** The client accepts structural parent updates alongside spawn baselines. */
    parentUpdates?: boolean;
    /** EHT layout hash: builtins replicate by heap layout, so both ends must run the same component ABI. */
    abiHash: string;
    /** The client's full replication table, for exact schema comparison. */
    components: ReplComponentSchema[];
    /** Whatever the server's `authenticate` reads (a token, a ticket). Absent for an anonymous client. */
    credentials?: unknown;
    /** A transfer ticket another server handed this client on the way here (see `ReplClosedMsg`). */
    transfer?: string;
}

export interface ReplHelloOk {
    ok: true;
    /** Server-assigned connection id, the ownership handle (0 = the server). */
    connectionId: number;
    /** The server's current fixed tick, so the client can offset its buffers. */
    tick: number;
    /** The server's fixed timestep in seconds (0 before its first tick); prediction replays inputs with it. */
    fixedDelta: number;
    /**
     * This server process, as a random id. netIds mean something only within
     * one: a client whose hello lands on a different one (another zone, the
     * same address after a restart) drops the ghosts it holds instead of
     * matching them to the new server's entities by number.
     */
    serverId?: string;
    /** Who the server says this is, when it authenticates players. The same player gets the same
     *  `connectionId` back while the server remembers them, so a reconnect lands on the same pawn. */
    playerId?: string;
}

export interface ReplHelloError {
    ok: false;
    error: string;
    /** True when trying again cannot help (bad credentials, a banned player);
     *  a client that redials stops on it. */
    fatal?: boolean;
    /**
     * Not here: say hello at `address` instead, showing `ticket` when there is
     * one. What a login routed to another zone is answered with.
     */
    redirect?: { address: string; ticket?: string };
}

export type ReplHelloResponse = ReplHelloOk | ReplHelloError;

/**
 * One replicated entity's spawn. Identity is protocol, not state; construction
 * is declared by archetype, not inferred; the baseline carries table components
 * with their declared fields and nothing else.
 */
export interface ReplSpawnEntity {
    netId: number;
    name: string;
    /** netId of the replicated parent, or 0 for a root. */
    parentNetId: number;
    /** Owning connection id. Protocol identity like `netId` — it is not a
     *  replicated field and must not become one. */
    owner: number;
    /** Which registered archetype builds this ghost; '' for a bare one. */
    archetype: string;
    /** Table components only, declared fields only; entity refs as netIds. */
    baseline: SceneComponentData[];
}

export type ReplParentUpdate = Pick<ReplSpawnEntity, 'netId' | 'parentNetId'>;

export interface ReplSpawnBatch {
    tick: number;
    entities: ReplSpawnEntity[];
    /** Current links for existing ghosts, when the client requested parent updates. */
    parents?: ReplParentUpdate[];
    /**
     * The whole of what the connection can see, sent once right after the
     * hello. A client that already holds ghosts (it reconnected) keeps the ones
     * named here, updated in place, and drops the rest.
     */
    initial?: boolean;
    /**
     * With `initial`: the server process it comes from. A client that held
     * ghosts of another drops them as it applies this batch — in order with
     * everything else it applies, which is the only place that decision is safe.
     */
    serverId?: string;
}

export interface ReplDespawnBatch {
    tick: number;
    netIds: number[];
}

/**
 * Server → client: replicated components that LEFT an entity that lives on.
 * Field deltas cannot carry this — a removed component stops being sampled, so
 * without its own op the client keeps the last values it saw for good.
 * `componentIds` are wire table ids (codec.ts), the same ids frames carry.
 */
export interface ReplComponentRemoveBatch {
    tick: number;
    entries: { netId: number; componentIds: number[] }[];
}

/**
 * Client → server input command. `actions` is game-defined (typically one
 * InputMap's values per fixed tick); `seq` is client-monotonic so stale
 * deliveries never overwrite newer state. The server keeps the latest for
 * `inputOf` and queues each once for `tickInputOf`, which prediction replays against.
 */
export interface ReplInputMsg {
    seq: number;
    actions: Record<string, unknown>;
}

/**
 * Server → client input acknowledgement: the authoritative state at `tick`
 * incorporates this connection's inputs up to and including `seq`. Client
 * prediction drops acknowledged inputs and replays the rest on top of the
 * authoritative state. Sent only when the acknowledged seq advances.
 */
export interface ReplAckMsg {
    tick: number;
    seq: number;
}

/** Why the server is closing a connection, sent just before it lets go. */
export type ReplCloseReason = 'replaced' | 'kicked' | 'transfer';

/**
 * Server → client: this connection is being closed on purpose. A client that
 * redials stops on it — a player replaced by a newer login must not log back
 * in and replace that one in turn.
 */
export interface ReplClosedMsg {
    reason: ReplCloseReason;
    message?: string;
    /** With `transfer`: the server to go to, and the ticket to show it. */
    address?: string;
    ticket?: string;
    /** With `transfer`: where to log in again if `address` cannot be reached. */
    fallback?: string;
}
