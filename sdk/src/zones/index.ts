// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   esengine/zones — a world split over server processes, one zone each,
 *          coordinated through a PersistStore all zones share.
 */
export { ZoneDirectory, type ZoneInfo, type ZoneDirectoryOptions } from './directory';
export {
    MemoryBus, BusHub, RemoteBus,
    type ZoneBus, type BusHubSocket, type BusHubOptions, type RemoteBusOptions,
} from './bus';
export { PlayerLeases, LeaseHeld, type PlayerLease, type PlayerLeasesOptions } from './leases';
export { TransferTickets, TicketRefused, type TransferTicket, type TransferTicketsOptions } from './tickets';
export {
    ZoneHost, defaultZoneRoute,
    type ZoneHostOptions, type ZoneRoute, type ZoneRouteContext, type ZoneRouteResult,
    type ZoneDrainOptions, type ZoneDrainReport,
} from './zoneHost';
