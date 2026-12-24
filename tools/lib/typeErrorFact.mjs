// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team

const V8 = /^Cannot (read|set) properties of (undefined|null) \((?:reading|setting) '(.*)'\)$/;
const QUICKJS = /^cannot (read|set) property '(.*)' of (undefined|null)$/;

/**
 * What a TypeError says happened: which field was read or set, and of what. ECMAScript leaves the message to each
 * JS engine, so two hosts running one source word the same throw differently. A message of any other shape is
 * answered as it is, and null (nothing thrown) as null.
 */
export function typeErrorFact(message) {
    if (message === null) return null;
    const v8 = V8.exec(message);
    if (v8 !== null) return `${v8[1]} '${v8[3]}' of ${v8[2]}`;
    const quick = QUICKJS.exec(message);
    if (quick !== null) return `${quick[1]} '${quick[2]}' of ${quick[3]}`;
    return message;
}
