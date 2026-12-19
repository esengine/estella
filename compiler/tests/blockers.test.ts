// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    blockers.test.ts
 * @brief   What would compile if: every per-frame system's FULL list of
 *          refusals, grouped into features, and the order of features that
 *          unlocks the most systems.
 *
 * @details coverage.test.ts counts the first refusal per system, which ranks
 *          the right features and says nothing of what doing one buys: a system
 *          cleared of its first refusal meets its second. This lowers with
 *          `collect`, so each system reports everything it needs (still a lower
 *          bound — a refused loop or `if` hides what is inside it), then picks
 *          greedily: the feature whose addition lets the most systems compile,
 *          given the ones already picked. Permanent refusals are what the
 *          contract excludes; a system with one is out of reach and is left out.
 *
 *          A report, printed for whoever chooses the next feature. It asserts
 *          only that it measured something.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinShapes, lowerProgram, verifySystem, type Diagnostic } from '../src/index';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EXAMPLES = join(ROOT, 'examples');

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) out.push(p);
    }
    return out;
}

/** A refusal as the feature that would clear it. Names are kept where they say
 *  WHICH feature (a component, a parameter, a method); elsewhere they would only
 *  split one feature into many. */
export function featureOf(message: string, source = ''): string {
    let m = message.replace(/\s+/g, ' ');
    // A helper's own refusal, reported at the call: the helper's reason is the feature.
    const helper = /^'[^']+' cannot be lowered: (.*)$/.exec(m);
    if (helper) m = helper[1]!;
    const rules: readonly [RegExp, (r: RegExpExecArray) => string][] = [
        [/no declared shape for component '([^']+)'/, (r) => `component shape: ${r[1]}`],
        [/'([^']+)' is not a parameter intrinsic/, (r) => `parameter: ${r[1]}`],
        [/^[\w$]+\.(\w+)\(…\) (?:is a resource method|needs a literal key)/, (r) => `resource method: .${r[1]}()`],
        [/^Math\.(\w+) is/, (r) => `Math.${r[1]}`],
        [/^CallExpression is not an expression this subset lowers \(([\w$]+)/, (r) => `call: ${r[1]}`],
        [/^a call statement must be a method on a declared channel \(([\w$]+)/, (r) => `call statement: ${r[1]}`],
        [/^(\w+) is not an expression this subset lowers/, (r) => `expression: ${r[1]}`],
        [/^(\w+) is not a statement this subset lowers/, (r) => `statement: ${r[1]}`],
        [/^operator '([^']+)' is not in this subset/, (r) => `operator ${r[1]}`],
        [/^resource '([^']+)' has no field/, (r) => `resource field: ${r[1]}`],
        [/^resource '([^']+)' keeps '[^']+' on the host/, (r) => `resource field kept on the host: ${r[1]}`],
        [/is not an event this program declares/, () => 'event declared elsewhere'],
        [/'([^']+)' is not a value this system declared/, (r) => outerValue(r[1]!, source)],
        [/is stored as (\w+), and compiled code writes one only/, (r) => `integer field write (${r[1]})`],
        [/a local cannot hold a (\w+)/, (r) => `local holding a ${r[1]}`],
    ];
    for (const [re, name] of rules) {
        const r = re.exec(m);
        if (r) return name(r);
    }
    return m.replace(/'[^']*'/g, "'…'").replace(/\d+(\.\d+)?/g, 'N').slice(0, 90);
}

/** Where a name a system reads but did not declare comes from, read off its file. */
function outerValue(name: string, source: string): string {
    const word = `\\b${name}\\b`;
    const imported = new RegExp(`^import\\b[^;]*${word}[^;]*;`, 'm').exec(source);
    if (imported) return /from\s+['"]esengine['"]/.test(imported[0]) ? 'outer value: engine import' : 'outer value: imported';
    if (new RegExp(`^(?:export\\s+)?(?:let|var)\\s+${word}`, 'm').test(source)) return 'outer value: module let that is not a number or boolean';
    if (new RegExp(`^(?:export\\s+)?const\\s+${word}`, 'm').test(source)) return 'outer value: module const that is not a literal';
    return 'outer value: enclosing function variable';
}

interface Blocked {
    readonly key: string;
    readonly features: ReadonlySet<string>;
    readonly permanent: readonly string[];
}

const sources = new Map<string, string>();
const sourceOf = (file: string): string => {
    let text = sources.get(file);
    if (text === undefined) sources.set(file, text = readFileSync(file, 'utf8'));
    return text;
};

function measure(): { blocked: Blocked[]; compiled: number; perFrame: number } {
    const byProject = new Map<string, string[]>();
    for (const f of walk(EXAMPLES).filter((p) => p.includes('src'))) {
        const project = f.slice(EXAMPLES.length + 1).split(sep)[0]!;
        const list = byProject.get(project);
        if (list) list.push(f); else byProject.set(project, [f]);
    }
    const blocked: Blocked[] = [];
    let compiled = 0;
    let perFrame = 0;
    for (const [project, files] of byProject) {
        const r = lowerProgram(files, builtinShapes(), { root: join(EXAMPLES, project), collect: true });
        const frame = new Set<string>();
        for (const f of files.filter((p) => p.endsWith('main.ts'))) {
            const src = readFileSync(f, 'utf8');
            for (const re of [/addSystemToSchedule\s*\(\s*Schedule\.\w+\s*,\s*(\w+)\s*\)/g, /\baddSystem\s*\(\s*(\w+)\s*\)/g]) {
                for (const m of src.matchAll(re)) frame.add(r.systemBindings.get(m[1]!) ?? m[1]!);
            }
        }
        const refusals = new Map<string, Diagnostic[]>();
        for (const d of r.refusals ?? []) {
            if (!d.system) continue;
            const list = refusals.get(d.system);
            if (list) list.push(d); else refusals.set(d.system, [d]);
        }
        for (const name of r.seen.filter((n) => frame.has(n))) {
            perFrame++;
            const sys = r.module.systems.find((s) => s.name === name);
            const verify = sys ? verifySystem(sys, r.module.comps, r.module.fns, r.module.structs) : [];
            if (sys && verify.length === 0) { compiled++; continue; }
            const ds = refusals.get(name) ?? [];
            const feature = (d: Diagnostic): string => featureOf(d.message, sourceOf(d.file));
            const features = new Set([...ds.map(feature), ...verify.map((e) => `verify: ${featureOf(e.message)}`)]);
            const permanent = [...new Set(ds.filter((d) => d.kind === 'permanent').map(feature))];
            blocked.push({ key: `${project}::${name}`, features, permanent });
        }
    }
    return { blocked, compiled, perFrame };
}

/** Greedy: the feature that lets the most reachable systems compile next. */
function plan(reachable: readonly Blocked[], steps: number): { feature: string; unlocked: string[] }[] {
    const chosen = new Set<string>();
    const done = new Set<string>();
    const out: { feature: string; unlocked: string[] }[] = [];
    for (let step = 0; step < steps; step++) {
        const candidates = new Set(reachable.flatMap((b) => (done.has(b.key) ? [] : [...b.features])));
        candidates.forEach((c) => { if (chosen.has(c)) candidates.delete(c); });
        if (candidates.size === 0) break;
        let best: { feature: string; unlocked: string[]; near: number } | null = null;
        for (const c of candidates) {
            const unlocked = reachable.filter((b) => !done.has(b.key)
                && [...b.features].every((f) => chosen.has(f) || f === c)).map((b) => b.key);
            // Ties broken by how many systems the feature brings one step closer.
            const near = reachable.filter((b) => !done.has(b.key) && b.features.has(c)).length;
            if (!best || unlocked.length > best.unlocked.length
                || (unlocked.length === best.unlocked.length && near > best.near)) best = { feature: c, unlocked, near };
        }
        chosen.add(best!.feature);
        best!.unlocked.forEach((k) => done.add(k));
        out.push({ feature: best!.feature, unlocked: best!.unlocked });
    }
    return out;
}

describe('what would compile if', () => {
    it('reports every per-frame system\'s refusals and the features that unlock the most', () => {
        const { blocked, compiled, perFrame } = measure();
        const reachable = blocked.filter((b) => b.permanent.length === 0);
        const counts = new Map<string, number>();
        for (const b of reachable) for (const f of b.features) counts.set(f, (counts.get(f) ?? 0) + 1);
        const oneAway = reachable.filter((b) => b.features.size === 1);
        const lines = [
            `per-frame: ${compiled}/${perFrame} compile; ${blocked.length - reachable.length} need what the contract excludes; `
                + `${reachable.length} reachable, needing ${(reachable.reduce((n, b) => n + b.features.size, 0) / Math.max(1, reachable.length)).toFixed(1)} features each on average`,
            '',
            'features in the most reachable systems:',
            ...[...counts].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([f, n]) => `  ${String(n).padStart(3)}  ${f}`),
            '',
            `one feature away (${oneAway.length}):`,
            ...[...new Map(oneAway.map((b) => [[...b.features][0]!, oneAway.filter((o) => o.features.has([...b.features][0]!)).map((o) => o.key)]))]
                .sort((a, b) => b[1].length - a[1].length)
                .map(([f, keys]) => `  ${String(keys.length).padStart(3)}  ${f}: ${keys.join(', ')}`),
            '',
            'greedy order (cumulative):',
            ...plan(reachable, 15).reduce<{ lines: string[]; total: number }>((acc, s, i) => {
                acc.total += s.unlocked.length;
                acc.lines.push(`  ${String(i + 1).padStart(2)}. ${s.feature}  +${s.unlocked.length} -> ${compiled + acc.total}`
                    + (s.unlocked.length > 0 ? `  (${s.unlocked.join(', ')})` : ''));
                return acc;
            }, { lines: [], total: 0 }).lines,
        ];
        console.log(lines.join('\n'));
        expect(perFrame).toBeGreaterThan(100);
        expect(blocked.every((b) => b.features.size > 0)).toBe(true);
    });
});
