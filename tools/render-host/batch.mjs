// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  One Electron for many scenes: run.mjs once per scene, in a window of its own.
 *
 * A scene's own run is a second or so of launch before anything is drawn, and a tier is eight hundred scenes. Here the
 * browser process stays, and each scene gets what a launch gave it: the environment it names and nothing of the scene
 * before, a page served on a port of its own (so an origin, and storage, of its own), a window of its own, and with the
 * window a renderer process of its own. What the scenes share is the browser process and the GPU service behind it.
 *
 * That sharing is why the caller (verify-render.mjs --batch) believes only a PASS from here. A scene that fails, times
 * out or is never reached is measured again by itself, in a process of its own, with the retries a lone run has: so a
 * scene before it can cost this run time, and cannot make it red.
 *
 * The scenes of one batch agree on what is decided before the app is ready (the backend, its adapter, a software GPU):
 * run.mjs sets those as command-line switches when it is first loaded, and a switch set later is not read.
 *
 *   electron tools/render-host/batch.mjs <jobs.json>      jobs: [{ id, env }]
 *
 * Prints `BATCH_BEGIN <id>` before a scene's output and `BATCH_END <id> <exit code>` after it.
 */
import { app } from 'electron';
import { readFileSync } from 'node:fs';

// The launcher reads this through a pipe; a launcher that was stopped is not to be answered with a dialog box.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => app.exit(0));
// A scene closes its window when it is done, and the app is not done with it.
app.on('window-all-closed', () => {});

const jobs = JSON.parse(readFileSync(process.argv.at(-1), 'utf8'));
/** What every scene inherits from the launch, as a lone run inherits its launcher's environment. */
const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('ESTELLA_VERIFY_')));

/**
 * Load run.mjs for one scene. Resolves once the module has been evaluated, with the promise of the scene's end: the
 * first of these is awaited at the top of this file, where Electron has not yet made the app ready, so the switches
 * run.mjs sets are in time. The scene's end is not awaited there: it comes after the app is ready.
 */
async function begin(job, index) {
  for (const name of Object.keys(process.env)) if (name.startsWith('ESTELLA_VERIFY_')) delete process.env[name];
  Object.assign(process.env, inherited, job.env);
  console.log(`BATCH_BEGIN ${job.id}`);
  let done;
  const ended = new Promise((resolve) => { done = resolve; });
  globalThis.__estellaRenderBatch = { done: (code, stop) => done({ code, stop: Boolean(stop) }) };
  try {
    // A query of its own: the module is evaluated again, with this scene's environment.
    await import(`./run.mjs?scene=${index}`);
  } catch (error) {
    console.error(String((error && error.stack) || error));
    done({ code: 1, stop: true });
  }
  return { ended };
}

const first = jobs.length ? await begin(jobs[0], 0) : null;

void (async () => {
  let running = first;
  for (let index = 0; running; index++) {
    const { code, stop } = await running.ended;
    console.log(`BATCH_END ${jobs[index].id} ${code}`);
    // A scene that ran out its time may still be running behind its verdict: nothing after it shares a process with it.
    if (stop || index + 1 >= jobs.length) break;
    running = await begin(jobs[index + 1], index + 1);
  }
  app.exit(0);
})();
