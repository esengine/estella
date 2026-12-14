#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  check-math-helpers.mjs — the scalar formulas are declared once, in sdk/src/math.
 *
 * A variant that means something else takes a name that says so (`clamp01OrZero`, `fract32`).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { corpusRoots, censusFindings, sourceFiles, ROOT } from './lib/sourceCensus.mjs';

const HELD = /^(sdk|pipeline)\/src\/.*\.ts$/;
const HOME = /^sdk\/src\/math\/|\.generated\./;
/** The public easing curves, whose `smoothstep(t)` names a curve rather than the edge form. */
const CURVES = 'sdk/src/animation/Easing.ts';
const NAMES = 'clamp|clamp01|lerp|fract|smoothstep|smootherstep|inverseLerp';
const DECLARATION = new RegExp(`^\\s*(?:export )?(?:function (${NAMES})\\(|const (${NAMES}) = (?:\\(|function|\\w+ =>))`);

const roots = corpusRoots();
const problems = censusFindings(roots);
let read = 0;
for (const file of roots.flatMap((root) => sourceFiles(root))) {
  if (!HELD.test(file) || HOME.test(file)) continue;
  read++;
  readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach((line, i) => {
    const found = DECLARATION.exec(line);
    const name = found?.[1] ?? found?.[2];
    if (!name || (file === CURVES && name.startsWith('smooth'))) return;
    problems.push(`${file}:${i + 1}  declares ${name}; import it from sdk/src/math/scalar`);
  });
}
if (read === 0) problems.push('no source files were read');

if (problems.length) {
  for (const p of problems) console.error(`  - ${p}`);
  console.error(`\ncheck-math-helpers: ${problems.length} problem(s).`);
  process.exit(1);
}
console.log(`check-math-helpers: ${read} file(s), no second declaration of a scalar formula.`);
