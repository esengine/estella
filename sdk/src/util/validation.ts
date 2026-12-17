// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    validation.ts
 * @brief   Component data validation utilities
 */

import { hasOwn } from './ownProperties';

type AssetFields = ReadonlySet<string> | readonly { readonly field: string }[];

export type ValidationError = {
    field: string;
    expected: string;
    actual: string;
    value: unknown;
};

export function validateComponentData(
    _componentName: string,
    defaults: Record<string, unknown>,
    data: Record<string, unknown>,
    assetFields?: AssetFields
): ValidationError[] {
    const errors: ValidationError[] = [];
    validateInto(errors, defaults, data, assetFields, '');
    return errors;
}

function validateInto(
    errors: ValidationError[],
    defaults: Record<string, unknown>,
    data: Record<string, unknown>,
    assetFields: AssetFields | undefined,
    prefix: string
): void {
    // Validation walks nested records on both scene load and component writes.
    // Keys avoid allocating a [key, value] tuple for every field at every depth.
    for (const field of Object.keys(data)) {
        const value = data[field];
        if (field.startsWith('_') && field !== '__proto__') continue;
        if (!hasOwn(defaults, field)) {
            // Unknown members fail only at the top level; nested objects legally
            // carry extras (colors read back from wasm keep ghost x/y/z/w).
            if (!prefix) {
                errors.push({
                    field,
                    expected: 'field to exist in component definition',
                    actual: 'unknown field',
                    value,
                });
            }
            continue;
        }

        const defaultValue = defaults[field];
        if (defaultValue === null || typeof defaultValue === 'undefined' || value === null || value === undefined) continue;
        const defaultType = typeof defaultValue;
        const valueType = typeof value;
        if (defaultType === valueType && defaultType !== 'object') continue;
        const expectedType = defaultType === 'object' && Array.isArray(defaultValue) ? 'array' : defaultType;
        const actualType = valueType === 'object' && Array.isArray(value) ? 'array' : valueType;

        if (expectedType !== actualType) {
            // Asset refs are a string ref ("@uuid:…"/"") or a runtime handle (0), so
            // a string/number mismatch is not an error. Top-level fields only.
            if (
                !prefix &&
                isAssetField(assetFields, field) &&
                ((expectedType === 'string' && actualType === 'number') ||
                    (expectedType === 'number' && actualType === 'string'))
            ) {
                continue;
            }
            errors.push({
                field: prefix ? `${prefix}.${field}` : field,
                expected: expectedType,
                actual: actualType,
                value,
            });
            continue;
        }

        // Same-shape plain objects: check member TYPES at depth ("size.x" holding
        // a string would otherwise sail through and reach the ABI as garbage).
        // Arrays are type-matched only — element schemas belong to their consumers.
        if (expectedType === 'object') {
            validateInto(
                errors,
                defaultValue as Record<string, unknown>,
                value as Record<string, unknown>,
                undefined,
                prefix ? `${prefix}.${field}` : field
            );
        }
    }
}

function isAssetField(fields: AssetFields | undefined, name: string): boolean {
    if (!fields) return false;
    if ('has' in fields) return fields.has(name);
    // Component metadata is already a small list. Read it only on a type
    // mismatch, without allocating a Set per write or caching mutable metadata.
    for (const entry of fields) if (entry.field === name) return true;
    return false;
}

/** A component's asset-ref field names, which {@link validateComponentData} validates leniently. */
export function assetFieldNames(component: { assetFields?: readonly { field: string }[] }): ReadonlySet<string> {
    return new Set((component.assetFields ?? []).map((a) => a.field));
}

export function formatValidationErrors(
    componentName: string,
    errors: ValidationError[]
): string {
    const lines = [`Invalid component data for "${componentName}":`];
    for (const err of errors) {
        lines.push(
            `  - Field "${err.field}": expected ${err.expected}, got ${err.actual} (${JSON.stringify(err.value)})`
        );
    }
    return lines.join('\n');
}
