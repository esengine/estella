// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  verify-desktop-render.mjs — a game packaged from the desktop template draws.
 *
 * `verify-template` proves an archive holds its files, which v0.36.0's Android
 * template also did while every game made from it opened on a black screen. The
 * native runtime could only ever be judged on a simulator or a phone — where an
 * OS dialog over the frame once made a dead app look healthy — because no runner
 * was the platform. The desktop runners ARE: this packages a real project the way
 * the editor's Package dialog does, runs the assembled app, and reads the frame it
 * put on the swapchain.
 *
 * The verdict is the host's own (native/host/Shot.cpp), which computes it exactly
 * as the web render checks do. Nothing here re-decides what "drew" means — a
 * second threshold would be a second answer to one question.
 *
 *   node tools/verify-desktop-render.mjs --tier pr
 *   node tools/verify-desktop-render.mjs --examples hello-world,particle-demo
 *   node tools/verify-desktop-render.mjs --project examples/hello-world
 *   node tools/verify-desktop-render.mjs --oracle oracle-sky-small-sun-centred,oracle-sky-small-sun-between-pixels --shots output/native-sun
 *
 * A missing template FAILS rather than skipping: this exists to gate a release,
 * and the release is the run that builds the template it is given.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installedTemplateDir } from '../build-tools/utils/nativeTemplate.js';
import { requireNativeHostSuccess } from './lib/nativeHostResult.mjs';
import { atTier, projectDir, GOLDEN, desktopPixels, desktopPixelsSkip } from './goldenProjects.mjs';
import { ROOT } from './lib/repo.mjs';
import { SIZE as ORACLE_SIZE } from './oracle/scene.mjs';
import { SHADOW_SCENES } from './oracle/shadows.mjs';
import { LENS_SCENES } from './oracle/lens.mjs';
import { SKY_SCENES } from './oracle/sky.mjs';

const HOST_OS = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';

/** The frame the shot is taken on. Late enough that the first scene has loaded
 *  and its assets are resident; early enough that a hang is still a red run. */
const SHOT_FRAME = 60;

const HARD_SHADOW_ORACLE = SHADOW_SCENES.find(({ id }) => id === 'oracle-sun-shadow');
// These shared scenes need only built-in assets and have desktop pixel probes.
const DESKTOP_ORACLES = [
    HARD_SHADOW_ORACLE,
    ...SKY_SCENES.filter(({ id }) => id.startsWith('oracle-sky-small-sun-')),
    SKY_SCENES.find(({ id }) => id === 'oracle-sky-subpixel-sun-at-horizon'),
    ...LENS_SCENES.filter(({ id }) => id.startsWith('oracle-shafts-sky-horizon-')),
];

function parseArgs(argv) {
    const opts = { examples: 'hello-world' };
    for (let i = 0; i < argv.length; i += 2) {
        const key = argv[i]?.replace(/^--/, '');
        if (key && argv[i + 1] !== undefined) opts[key] = argv[i + 1];
    }
    return opts;
}

/**
 * Points a packaged game must have drawn, read out of the raw capture — the
 * host's verdict only answers "did anything draw".
 *
 * The capture is bottom-up and BGRA unless the host says RGBA (Shot.cpp logs
 * which); `y` is measured from the TOP, as every other expectation here is.
 */
function probePixels(rawPath, verdict, output, points) {
    const bytes = readFileSync(rawPath);
    const { w, h } = { w: verdict.w, h: verdict.h };
    if (bytes.length < w * h * 4) return [{ ok: false, why: `capture is ${bytes.length} bytes, ${w}x${h} needs ${w * h * 4}` }];
    const bgra = !shotIsRgba(output);
    return points.map((pt) => {
        const px = Math.min(w - 1, Math.max(0, Math.round(pt.x * (w - 1))));
        const py = Math.min(h - 1, Math.max(0, Math.round(pt.y * (h - 1))));
        const i = ((h - 1 - py) * w + px) * 4;
        const got = bgra ? [bytes[i + 2], bytes[i + 1], bytes[i]] : [bytes[i], bytes[i + 1], bytes[i + 2]];
        const tol = pt.tol ?? 30;
        const ok = got.every((c, k) => Math.abs(c - pt.rgb[k]) <= tol);
        return { ok, why: ok ? '' : `${pt.x}x${pt.y}: want [${pt.rgb}] ±${tol}, got [${got}]` };
    });
}

function shotIsRgba(output) {
    return /shot: \d+x\d+ RGBA bottom-up/.test(output);
}

function saveShot(result, label, shots) {
    if (!shots || !result.verdict) return;
    const { raw, verdict: { w, h }, output } = result;
    mkdirSync(shots, { recursive: true });
    execFileSync(process.execPath, [
        path.join(ROOT, 'tools', 'shot-to-png.mjs'), raw, String(w), String(h),
        ...(shotIsRgba(output) ? ['--rgba'] : []), '-o', path.join(shots, `${label}.png`),
    ], { stdio: 'inherit' });
}

/** The verdict line the host logs, parsed. Null when it never got that far. */
function verdictIn(output) {
    const at = output.lastIndexOf('shot verdict:');
    if (at < 0) return null;
    const brace = output.indexOf('{', at);
    const end = output.indexOf('}', brace);
    if (brace < 0 || end < 0) return null;
    try {
        return JSON.parse(output.slice(brace, end + 1));
    } catch {
        return null;
    }
}

function packageAndRun(project, templateDir, work) {
    const out = path.join(work, path.basename(project));
    mkdirSync(out, { recursive: true });
    execFileSync(process.execPath, [
        path.join(ROOT, 'pipeline', 'bin', 'estella.mjs'), 'export', project,
        '--platform', 'desktop', '--out', out, '--template', templateDir,
    ], { cwd: ROOT, stdio: 'inherit' });

    const name = JSON.parse(readFileSync(path.join(out, 'app.config.json'), 'utf8')).name;
    // Three layouts, not two: Linux is Windows' shape without the extension, and
    // treating "not macOS" as Windows looks for a .exe that a Linux build never
    // produced — a judge failing on its own path arithmetic.
    const exe = HOST_OS === 'macos' ? path.join(out, `${name}.app`, 'Contents', 'MacOS', name)
        : HOST_OS === 'windows' ? path.join(out, name, `${name}.exe`)
            : path.join(out, name, name);
    if (!existsSync(exe)) throw new Error(`no assembled app at ${exe}`);

    // From a directory that is NOT the app's: a player's launcher does the same,
    // and anything the host resolves relative to the working directory rather than
    // to itself passes here and fails on their machine.
    const run = spawnSync(exe, [], {
        cwd: ROOT,
        env: { ...process.env, ESTELLA_HIDDEN_WINDOW: process.env.ESTELLA_HIDDEN_WINDOW ?? '1', ESTELLA_SHOT: path.join(out, 'frame.raw'), ESTELLA_SHOT_FRAME: String(SHOT_FRAME), ESTELLA_SHOT_QUIT: '1' },
        encoding: 'utf8',
        timeout: 120_000,
    });
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    requireNativeHostSuccess(run, path.basename(project));
    return { verdict: verdictIn(output), status: run.status, output, raw: path.join(out, 'frame.raw') };
}

/** What a golden project says its packaged frame must contain, or null. */
function desktopPixelsFor(id) {
    try {
        return desktopPixels(GOLDEN.find((g) => g.id === id), HOST_OS);
    } catch {
        return null;
    }
}

/**
 * A linear project's colours on the packaged host: a grey of 0.2 in linear light must reach the screen encoded, 124, and not as 51. The
 * host knew nothing of the project's colour space, and every linear game showed its linear values, far too dark, for as long as there
 * was a native road. No project could say so: the frames drew, and the probes compare against what each one looked like.
 */
function linearColourReachesTheScreen(templateDir, work) {
    const project = path.join(work, 'linear-colour-project');
    mkdirSync(path.join(project, 'assets', 'scenes'), { recursive: true });
    writeFileSync(path.join(project, 'project.esproject'), JSON.stringify({
        formatVersion: '1', name: 'LinearColour', version: '1.0.0', tag: '3D', defaultScene: 'assets/scenes/main.esscene',
        designResolution: { width: 640, height: 360 }, spineVersion: 'none',
        features: { rendering: { colorSpace: 'linear' } },
    }));
    writeFileSync(path.join(project, 'assets', 'scenes', 'main.esscene'), JSON.stringify({
        version: 4, name: 'Main', entities: [
            { id: 0, name: 'Camera', parent: null, children: [], visible: true, components: [
                { type: 'Transform', data: { position: { x: 0, y: 0, z: 500 } } },
                { type: 'Camera', data: { projectionType: 0, fov: 60, nearPlane: 1, farPlane: 2000, isActive: true, priority: 0, clearFlags: 3 } },
            ] },
            { id: 1, name: 'Grey', parent: null, children: [], visible: true, components: [
                { type: 'Transform', data: { scale: { x: 20, y: 20, z: 1 } } },
                { type: 'MeshRenderer', data: { mesh: 'builtin:cube', lit: false, opaque: true, color: { r: 0.2, g: 0.2, b: 0.2, a: 1 } } },
            ] },
        ],
    }));
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'asset-meta.js'), path.join(project, 'assets')], { stdio: 'pipe' });
    const { verdict, raw } = packageAndRun(project, templateDir, work);
    // The block fills the frame, so `rendered`, which asks for more than one colour, is not the question here.
    if (!verdict) return 'no frame was captured';
    const pixels = readFileSync(raw);
    const at = (Math.floor(verdict.h / 2) * verdict.w + Math.floor(verdict.w / 2)) * 4;
    const grey = pixels[at];
    return Math.abs(grey - 124) <= 6 ? null : `a linear grey of 0.2 reached the screen as ${grey}, not 124`
        + (Math.abs(grey - 51) <= 6 ? ': that is the value with no encode, so the host ignored the colour space of the project' : '');
}

function packageOracle(oracle, name, templateDir, work) {
    const project = path.join(work, oracle.id);
    mkdirSync(path.join(project, 'assets', 'scenes'), { recursive: true });
    writeFileSync(path.join(project, 'project.esproject'), JSON.stringify({
        formatVersion: '1', name, version: '1.0.0', tag: '3D',
        defaultScene: 'assets/scenes/main.esscene', spineVersion: 'none',
        designResolution: { width: ORACLE_SIZE, height: ORACLE_SIZE },
        // The shared oracles specify the working colour space and expect display encoding without a tone curve.
        features: { rendering: { colorSpace: oracle.colorSpace } },
    }));
    writeFileSync(path.join(project, 'assets', 'scenes', 'main.esscene'), JSON.stringify(oracle.doc));
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'asset-meta.js'), path.join(project, 'assets')], { stdio: 'pipe' });

    const result = packageAndRun(project, templateDir, work);
    const { verdict } = result;
    if (verdict?.w !== ORACLE_SIZE || verdict?.h !== ORACLE_SIZE) {
        throw new Error(`expected a ${ORACLE_SIZE}x${ORACLE_SIZE} capture, got ${JSON.stringify(verdict)}`);
    }
    return result;
}

function matchDesktopOracle(oracle, templateDir, work, shots) {
    const result = packageOracle(oracle, oracle.id, templateDir, work);
    saveShot(result, oracle.id, shots);
    const { verdict } = result;
    const failures = probePixels(result.raw, verdict, result.output, oracle.expect).filter(({ ok }) => !ok);
    if (failures.length) {
        throw new Error(`${failures.length}/${oracle.expect.length} probes differed: ${failures[0].why}`);
    }
    return oracle.expect.length;
}

function fallingRainMatchesOracle(templateDir, work) {
    const oracle = LENS_SCENES.find(({ id }) => id === 'oracle-rain-falls-perspective');
    const { raw, verdict } = packageOracle(oracle, 'FallingRainOracle', templateDir, work);
    const bytes = readFileSync(raw);
    const total = verdict.w * verdict.h;
    if (!verdict.rendered || bytes.length !== total * 4) throw new Error('no complete rain frame was drawn');

    // The reference floor is grey, so the match is independent of the capture channel order.
    const [{ rgb: [grey], tol, atMost }] = oracle.count;
    let floor = 0;
    for (let i = 0; i < bytes.length; i += 4) {
        if (Math.abs(bytes[i] - grey) <= tol && Math.abs(bytes[i + 1] - grey) <= tol && Math.abs(bytes[i + 2] - grey) <= tol) floor++;
    }
    if (floor < total / 2 || floor > atMost) {
        throw new Error(`expected between ${total / 2} and ${atMost} floor pixels, got ${floor}`);
    }
    return total - floor;
}

function aSaveSurvivesARelaunch(templateDir, work) {
    const project = path.join(work, 'save-survives-project');
    mkdirSync(path.join(project, 'assets', 'scenes'), { recursive: true });
    mkdirSync(path.join(project, 'src'), { recursive: true });
    writeFileSync(path.join(project, 'project.esproject'), JSON.stringify({
        formatVersion: '1', name: 'SaveSurvives', version: '1.0.0', tag: '3D', defaultScene: 'assets/scenes/main.esscene',
        designResolution: { width: 640, height: 360 }, spineVersion: 'none',
    }));
    writeFileSync(path.join(project, 'assets', 'scenes', 'main.esscene'), JSON.stringify({
        version: 4, name: 'Main', entities: [
            { id: 0, name: 'Camera', parent: null, children: [], visible: true, components: [
                { type: 'Transform', data: { position: { x: 0, y: 0, z: 500 } } },
                { type: 'Camera', data: { projectionType: 0, fov: 60, nearPlane: 1, farPlane: 2000, isActive: true, priority: 0, clearFlags: 3 } },
            ] },
            { id: 1, name: 'Block', parent: null, children: [], visible: true, components: [
                { type: 'Transform', data: { scale: { x: 4, y: 4, z: 1 } } },
                { type: 'MeshRenderer', data: { mesh: 'builtin:cube', lit: false, opaque: true, color: { r: 0.9, g: 0.4, b: 0.1, a: 1 } } },
            ] },
        ],
    }));
    writeFileSync(path.join(project, 'src', 'main.ts'), [
        "import { addStartupSystem, defineSystem, Storage } from 'esengine';",
        'addStartupSystem(defineSystem([], () => {',
        "    const launches = (Storage.getNumber('launches', 0) ?? 0) + 1;",
        "    Storage.setNumber('launches', launches);",
        "    Storage.setNumber('written-after', launches);",
        '    console.log(`save-survives launches=${launches}`);',
        "}, { name: 'SaveSurvivesProbe' }));",
        '',
    ].join('\n'));
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'asset-meta.js'), path.join(project, 'assets')], { stdio: 'pipe' });
    const counts = [];
    for (let launch = 0; launch < 3; launch += 1) {
        const { output } = packageAndRun(project, templateDir, work);
        const said = /save-survives launches=(\d+)/.exec(output);
        if (!said) return `launch ${launch + 1} never reported its count, so the script did not run`;
        counts.push(Number(said[1]));
    }
    return counts[1] === counts[0] + 1 && counts[2] === counts[0] + 2 ? null
        : `three launches counted ${counts.join(', ')}: each has to read what the one before it saved`
            + (counts[2] === counts[1] ? ', and the save stopped changing after one launch, so a write over an existing save is failing' : '');
}

const opts = parseArgs(process.argv.slice(2));
const oracleIds = opts.oracle?.split(',').map((id) => id.trim());
const selectedOracles = oracleIds?.map((id) => DESKTOP_ORACLES.find((oracle) => oracle.id === id));
if (selectedOracles?.some((oracle) => !oracle)) {
    console.error(`verify-desktop-render: supported oracles are ${DESKTOP_ORACLES.map(({ id }) => id).join(', ')}`);
    process.exit(2);
}
const templateDir = opts.template ?? installedTemplateDir(
    JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, HOST_OS);
if (!templateDir || !existsSync(templateDir)) {
    console.error(`verify-desktop-render: no ${HOST_OS} runtime template installed — build one with `
        + `\`node build-tools/cli.js native --target ${HOST_OS}\`.`);
    process.exit(1);
}

if (selectedOracles) {
    const work = mkdtempSync(path.join(tmpdir(), 'estella-desktop-oracle-'));
    try {
        for (const oracle of selectedOracles) {
            try {
                const passed = matchDesktopOracle(oracle, templateDir, work, opts.shots);
                console.log(`✓ ${oracle.id}: ${passed} shared pixel probes passed`);
            } catch (err) {
                console.error(`✗ ${oracle.id}: ${err.message}`);
                process.exitCode = 1;
            }
        }
    } finally {
        rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
    process.exit(process.exitCode ?? 0);
}

/** Golden projects at `tier` that ask for a desktop package. A tier nobody spells
 *  right is a workflow typo, and it should read as one rather than as a stack. */
function goldenDesktopProjects(tier) {
    try {
        return atTier(tier).filter((g) => g.targets.includes('desktop')).map((g) => projectDir(g.id));
    } catch (err) {
        console.error(`✗ ${err.message}`);
        process.exit(2);
    }
}

// `--tier` takes the corpus from the golden registry — the same projects the web
// and mini-game launchers carry, so "desktop is covered" means the same set of
// games rather than whichever two were named here years ago.
const projects = opts.project
    ? [path.resolve(opts.project)]
    : opts.tier
        ? goldenDesktopProjects(opts.tier)
        : opts.examples.split(',').map((n) => path.join(ROOT, 'examples', n.trim()));

if (projects.length === 0) {
    console.error(`✗ no projects selected${opts.tier ? ` — no golden project at tier "${opts.tier}" targets desktop` : ''}`);
    process.exit(1);
}
console.log(`${projects.length} project(s)${opts.tier ? ` (golden ${opts.tier})` : ''}`);

const work = mkdtempSync(path.join(tmpdir(), 'estella-desktop-render-'));
let failed = 0;
try {
    for (const project of projects) {
        const label = path.basename(project);
        let result;
        try {
            result = packageAndRun(project, templateDir, work);
            saveShot(result, label, opts.shots);
        } catch (err) {
            console.error(`✗ ${label}: ${err.message}`);
            failed += 1;
            continue;
        }
        const { verdict } = result;
        if (!verdict) {
            // No verdict at all is the launch that died, and the tail is the only
            // evidence of where.
            console.error(`✗ ${label}: no frame was captured (exit ${result.status})`);
            console.error(result.output.split('\n').slice(-25).join('\n'));
            failed += 1;
        } else if (!verdict.rendered) {
            console.error(`✗ ${label}: ran and drew nothing — ${JSON.stringify(verdict)}`);
            // The host already said why, and a runner's log is the only place anyone
            // reads it: a SyntaxError in the SDK bundle looked like a blank screen.
            const said = result.output.split('\n').filter((l) => /\bERROR\b/.test(l));
            if (said.length > 0) console.error(said.slice(0, 12).join('\n'));
            failed += 1;
        } else {
            const points = desktopPixelsFor(label);
            // Never silently: a check that does not run has to say so where the
            // result is read, or its absence reads as a pass.
            const skipped = desktopPixelsSkip(GOLDEN.find((g) => g.id === label), HOST_OS);
            if (skipped) console.log(`  … ${skipped}`);
            const probes = points ? probePixels(result.raw, verdict, result.output, points) : [];
            const bad = probes.filter((r) => !r.ok);
            if (bad.length > 0) {
                console.error(`✗ ${label}: drew, but not what it declared`);
                for (const b of bad) console.error(`    ${b.why}`);
                failed += 1;
            } else {
                console.log(`✓ ${label}: ${verdict.w}x${verdict.h}, spread ${verdict.spread}`
                    + (probes.length ? `, ${probes.length} point(s) as declared` : ''));
            }
        }
    }
    const wrong = linearColourReachesTheScreen(templateDir, work);
    if (wrong) {
        console.error(`✗ linear colour: ${wrong}`);
        failed += 1;
    } else {
        console.log('✓ linear colour: a linear project is encoded on the way to the screen');
    }
    try {
        console.log(`✓ hard sun shadow: ${matchDesktopOracle(HARD_SHADOW_ORACLE, templateDir, work, opts.shots)} shared pixel probes passed`);
    } catch (err) {
        console.error(`✗ hard sun shadow: ${err.message}`);
        failed += 1;
    }
    try {
        console.log(`✓ falling rain: ${fallingRainMatchesOracle(templateDir, work)} pixels differ from the reference floor`);
    } catch (err) {
        console.error(`✗ falling rain: ${err.message}`);
        failed += 1;
    }
    let lost;
    try {
        lost = aSaveSurvivesARelaunch(templateDir, work);
    } catch (err) {
        lost = err.message;
    }
    if (lost) {
        console.error(`✗ save survives: ${lost}`);
        failed += 1;
    } else {
        console.log('✓ save survives: three launches each read what the one before saved');
    }
} finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

if (failed > 0) {
    console.error(`verify-desktop-render: ${failed} of ${projects.length} did not draw what they declare.`);
    process.exit(1);
}
console.log(`verify-desktop-render: ${projects.length} packaged game(s) drew on ${HOST_OS}.`);
