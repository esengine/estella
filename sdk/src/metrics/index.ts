// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    index.ts
 * @brief   esengine/metrics — what a server process reports about itself, in the
 *          Prometheus text format or flat JSON, with a `/metrics` request handler.
 */
export {
    MetricsRegistry, metricsHandler,
    type MetricsRegistryOptions, type MetricSample, type MetricCollector, type MetricLabels, type MetricType, type MetricsResponse,
} from './registry';
export { Histogram, MS_BUCKETS } from './histogram';
export { replicationMetrics, zoneMetrics, playerPersistenceMetrics, processMetrics } from './collectors';
