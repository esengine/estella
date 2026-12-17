// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    identity.ts
 * @brief   Host sign-in as an engine service, ending at the one-time code.
 *
 * Exchanging the code needs the app secret, so it belongs to the game's server.
 * `login()` resolves `{ code }` so call sites must name it. There is no local
 * provider: a pretend code is one no server can exchange.
 */
import { defineResource } from '../ecs/resource';
import { platformCanSignIn, platformCheckSession, platformLogin } from '../platform';

/** What a sign-in yields: the code, and nothing that resembles a session. */
export interface LoginResult {
    /**
     * Send it to your server to exchange for a session. Short-lived and
     * single-use: cache the session, never this.
     */
    code: string;
}

export class IdentityAPI {
    /** Whether this platform can sign a player in at all. */
    get available(): boolean {
        return platformCanSignIn();
    }

    /**
     * Rejects with the host's own reason on failure, and at once where the
     * platform has no sign-in rather than hanging.
     */
    async login(): Promise<LoginResult> {
        return { code: await platformLogin() };
    }

    /**
     * Whether the host still regards the last sign-in as current, to skip a
     * login while your server's session is good. False without sign-in.
     */
    sessionValid(): Promise<boolean> {
        return platformCheckSession();
    }
}

export const Identity = defineResource<IdentityAPI>(null!, 'Identity');
