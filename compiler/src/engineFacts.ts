// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    engineFacts.ts
 * @brief   Estella's facts, handed to the compiler core.
 *
 * @details Every value here has its author in the SDK: EHT's component table,
 *          the resource declarations, the ABI's struct sizes and digests, and
 *          the exact trig polynomial. This file only collects them; it must not
 *          compute anything of its own, or the compiler and the runtime would
 *          have two answers to the same question.
 */
import type { EngineFacts } from '../core/src/engine';
import { PTR_LAYOUTS } from '../../sdk/src/wasm/ptrLayouts.generated';
import {
    RESOURCE_NAMES, RESOURCE_SHAPES, resourceBlockBytes, resourceLayout, resourceMethodBit,
} from '../../sdk/src/ecs/resourceShapes';
import {
    CMD_DESPAWN, CMD_REMOVE, CMD_WORDS, EVENT_OUT_WORDS, QUERYROWS_WORDS, SYSCTX_WORDS,
    engineAbiDigest, fnv1a64, projectShapeDigest,
} from '../../sdk/src/ecs/aot/abiDigest';
import { EXACT_COEFFICIENTS, exact } from '../../sdk/src/math/exact';
import { mulberry32At, mulberry32Next, stringId } from '../../sdk/src/math/hash';
import { AOT_RANDOM_RESOURCE } from '../../sdk/src/ecs/aot/randomState';
import { SCRIPT_RESOURCES, SCRIPT_SHAPES } from '../../sdk/src/ecs/scriptShapes.generated';

export const estellaEngine: EngineFacts = {
    components: PTR_LAYOUTS,
    // The SDK's own script components, as ScriptPool lays them out.
    scriptComponents: SCRIPT_SHAPES,
    // And its script-defined resources, mirrored by the field order the runtime reads.
    scriptResources: SCRIPT_RESOURCES,
    resources: {
        names: RESOURCE_NAMES,
        declared: (name) => RESOURCE_SHAPES[name]?.fields ?? null,
        layout: resourceLayout,
        blockBytes: resourceBlockBytes,
        methodBit: resourceMethodBit,
    },
    abi: {
        SYSCTX_WORDS, QUERYROWS_WORDS, EVENT_OUT_WORDS, CMD_WORDS, CMD_DESPAWN, CMD_REMOVE,
        engineAbiDigest, projectShapeDigest, fnv1a64,
    },
    // ScriptPool stores a string field as this id; scriptStrings holds the text.
    strings: { id: stringId },
    // The SDK's one mulberry32; the emitted C repeats its steps.
    random: { resource: AOT_RANDOM_RESOURCE, next: mulberry32Next, value: mulberry32At },
    exact: {
        coefficients: EXACT_COEFFICIENTS,
        // Every bundle of a project runs its Math.sin / Math.cos as these
        // (pipeline projectSourcesPlugin), so a compiled one computes the same.
        replacesMath: true,
        sin: exact.sin,
        cos: exact.cos,
    },
};
