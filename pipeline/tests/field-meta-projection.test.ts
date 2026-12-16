// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  A project component's field metadata reaches the editor whole. The projection picked the keys it knew, and
 *        every key the SDK added later (map, records, shownWhen, ...) was dropped on the way: a map field vanished from
 *        the inspector and a conditional one never hid. `Required<FieldMeta>` below fails to compile when FieldMeta
 *        grows a key this does not exercise.
 */
import { describe, expect, it } from 'vitest';
import type { FieldMeta } from 'esengine';
import { pickFieldMeta } from '../src/project/extractSchemas';

const every: Required<FieldMeta> = {
  integer: true,
  maxField: 'outer',
  enum: [{ label: 'A', value: 0 }],
  enumSource: 'sortingLayers',
  labelSource: 'players',
  flags: [{ label: 'Bit', value: 1 }],
  gradient: true,
  curve: true,
  map: true,
  effectStack: true,
  rowLabelsFrom: 'names',
  records: { columns: [{ key: 'w', kind: 'number', min: 0, step: 0.1 }], defaults: { w: 1 } },
  bitmask: { bits: 16, source: 'collisionLayers' },
  min: 0,
  max: 10,
  step: 1,
  slider: true,
  unit: 'm',
  normalizedOf: 'size',
  shownWhen: { field: 'mode', values: [1, 2] },
  label: 'Field',
  tooltip: 'What it does.',
  category: 'Group',
  advanced: true,
};

describe('a project component\'s field metadata', () => {
  it('is projected with every key the SDK declares', () => {
    expect(pickFieldMeta({ field: every })).toEqual({ field: every });
  });

  it('leaves out a field that declares nothing', () => {
    expect(pickFieldMeta({ bare: {} })).toBeUndefined();
  });
});
