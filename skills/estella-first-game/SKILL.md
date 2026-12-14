---
name: estella-first-game
description: Two whole small games for Estella, 2D and 3D, with every file and scene edit - score, lives or a clock, win, lose and restart - that pass verify as written. Read it when asked to make a game from nothing, or when a request from the browser (three.js, canvas, WebGL) is to be made in Estella instead.
---

# A whole first game

Both games below ran and passed `verify` exactly as written. Copy the one nearest to what was asked, see it pass, then change
it into the game: a working game changed in small steps goes faster than a new one written blind. The tools' order and the two
worlds are in `estella-workflow`.

## If you are used to three.js or a canvas

| There | Here |
|---|---|
| a `requestAnimationFrame` loop | systems added to `Schedule.Update` in `src/main.ts`; `Res(Time).delta` is seconds |
| `new Mesh(geometry, material)`, `scene.add` | `cmds.spawn().insert(Transform, ...).insert(MeshRenderer, { mesh: 'builtin:sphere', ... })`, or an entity in the scene |
| an array of objects you loop over | a component on each, and a `Query` for it |
| `mesh.position.x = 1` | `Query(Mut(Transform), Star)`, then `transform.position.x = 1` |
| `scene.remove(mesh)` | `cmds.despawn(entity)` |
| `addEventListener('keydown')` | `Res(Input)`: `isKeyDown` while held, `isKeyPressed` on the frame it goes down |
| a `<div>` for the score | a `Text` under a `Canvas` in the scene |
| globals for score and lives | a component on one entity, so the Inspector shows it and `verify` can read it |
| metres | 100 world units to the metre |

Put in the scene what there is one of (the player, the HUD, the light); spawn from code what comes and goes.

## The order

1. `list_project_templates` gives the template's `dir`; `create_project`, then `open_project`.
2. Write the files with `write_project_file` (in the `code` group; it can be called by name at once), the acceptance too.
3. `check_scripts`, then `apply_scene_ops` with the ops. The scripts come first: the ops add components they declare.
4. `save_scene`, then `verify { acceptance: "acceptance/game.json" }`, then `screenshot { crop: "game" }` while it plays.

## 2D: catch the falling stars

From the `blank` template. A / D or the arrows move the basket, three missed stars end the game, Space starts again.

`src/components.ts`:

```ts
import { defineComponent } from 'esengine';

export const Basket = defineComponent('Basket', { speed: 520 });
export const Star = defineComponent('Star', { speed: 220 });
/** The whole round, on the HUD entity: the Inspector shows it, and verify can read it. */
export const Round = defineComponent('Round', { score: 0, lives: 3, spawned: 0, wait: 0 });
```

`src/game.ts`:

```ts
import { defineSystem, Query, Mut, Res, Time, Input, Commands, Transform, Sprite, Text } from 'esengine';
import { Basket, Star, Round } from './components';

const EDGE = 360;      // the view is 800 x 600 world units, centred on 0, 0
const FLOOR = -320;
const CATCH_X = 70;
const CATCH_Y = 24;

export const basketSystem = defineSystem(
    [Query(Mut(Transform), Basket), Res(Input), Res(Time)],
    (baskets, input, time) => {
        let x = 0;
        if (input.isKeyDown('ArrowLeft') || input.isKeyDown('KeyA')) x -= 1;
        if (input.isKeyDown('ArrowRight') || input.isKeyDown('KeyD')) x += 1;
        for (const [, transform, basket] of baskets) {
            const next = transform.position.x + x * basket.speed * time.delta;
            transform.position.x = Math.max(-EDGE, Math.min(EDGE, next));
        }
    },
    { name: 'BasketSystem' },
);

export const spawnSystem = defineSystem(
    [Query(Mut(Round)), Res(Time), Commands()],
    (rounds, time, cmds) => {
        for (const [, round] of rounds) {
            if (round.lives <= 0) continue;
            round.wait -= time.delta;
            if (round.wait > 0) continue;
            // Sooner and faster as the score climbs. The places are spread by a formula, so verify plays the same game each time.
            round.wait = Math.max(0.4, 1.1 - round.score * 0.03);
            cmds.spawn()
                .insert(Transform, { position: { x: Math.sin(round.spawned * 2.4) * 320, y: 320, z: 0 } })
                .insert(Sprite, { size: { x: 26, y: 26 }, color: { r: 1, g: 0.8, b: 0.25, a: 1 } })
                .insert(Star, { speed: 220 + round.score * 8 });
            round.spawned += 1;
        }
    },
    { name: 'SpawnSystem' },
);

export const starSystem = defineSystem(
    [Query(Mut(Transform), Star), Query(Transform, Basket), Query(Mut(Round)), Res(Time), Commands()],
    (stars, baskets, rounds, time, cmds) => {
        const basket = [...baskets][0]?.[1].position;
        if (!basket) return;
        for (const [, round] of rounds) {
            for (const [entity, transform, star] of stars) {
                transform.position.y -= star.speed * time.delta;
                transform.rotation.z = Math.sin(transform.position.y * 0.01);
                const caught = Math.abs(transform.position.x - basket.x) < CATCH_X
                    && Math.abs(transform.position.y - basket.y) < CATCH_Y;
                if (!caught && transform.position.y > FLOOR) continue;
                cmds.despawn(entity);
                if (round.lives <= 0) continue;
                if (caught) round.score += 1;
                else round.lives -= 1;
            }
        }
    },
    { name: 'StarSystem' },
);

export const hudSystem = defineSystem(
    [Query(Mut(Round), Mut(Text)), Res(Input)],
    (huds, input) => {
        for (const [, round, text] of huds) {
            if (round.lives <= 0 && input.isKeyPressed('Space')) {
                round.score = 0;
                round.lives = 3;
                round.spawned = 0;
                round.wait = 0;
            }
            text.content = round.lives > 0
                ? `Stars ${round.score}   Lives ${round.lives}`
                : `Game over: ${round.score} stars. Press Space`;
        }
    },
    { name: 'HudSystem' },
);
```

`src/main.ts`:

```ts
import { addSystemToSchedule, Schedule } from 'esengine';

import './components';
import { basketSystem, spawnSystem, starSystem, hudSystem } from './game';

addSystemToSchedule(Schedule.Update, basketSystem);
addSystemToSchedule(Schedule.Update, spawnSystem);
addSystemToSchedule(Schedule.Update, starSystem);
addSystemToSchedule(Schedule.Update, hudSystem);
```

The ops:

```json
[
  { "op": "create", "name": "Basket", "components": ["Transform", "Sprite", "Basket"],
    "fields": { "Transform.position": { "x": 0, "y": -240, "z": 0 }, "Sprite.size": { "x": 120, "y": 22 },
      "Sprite.color": { "r": 0.35, "g": 0.75, "b": 1, "a": 1 } } },
  { "op": "create", "ref": "ui", "name": "UI", "components": ["Transform", "UINode", "Canvas"],
    "fields": { "Canvas.designResolution": { "x": 800, "y": 600 } } },
  { "op": "create", "name": "Hud", "parent": "$ui", "components": ["Transform", "UINode", "Text", "Round"],
    "fields": { "UINode.position": 1, "UINode.insetLeft": { "value": 24, "unit": 0 }, "UINode.insetTop": { "value": 20, "unit": 0 },
      "Text.content": "Stars 0   Lives 3", "Text.fontSize": 26 } }
]
```

`acceptance/game.json`:

```json
{ "frames": 600,
  "inputs": [
    { "frame": 200, "kind": "key_down", "code": "KeyD" },
    { "frame": 260, "kind": "key_up", "code": "KeyD" }],
  "expect": [
    { "entity": "Hud", "component": "Round", "field": "score", "op": ">=", "value": 1, "says": "the first star was caught" },
    { "entity": "Hud", "component": "Round", "field": "lives", "op": "<", "value": 3, "says": "a missed star costs a life" },
    { "entity": "Basket", "component": "Transform", "field": "position.x", "op": ">", "value": 100, "says": "D moves the basket right" }] }
```

## 3D: find the orbs before the clock runs out

From the `3d-starter` template, whose ground, light, sky, `Hero`, walking (`src/systems/walk.ts`) and camera
(`src/systems/camera.ts`) stay as they are. WASD walks, Space jumps, R plays again.

`src/components.ts`:

```ts
import { defineComponent } from 'esengine';

export const Orb = defineComponent('Orb', { baseY: 60, phase: 0 });
/** The whole round, on the HUD entity: the Inspector shows it, and verify can read it. */
export const Round = defineComponent('Round', { found: 0, total: 0, timeLeft: 0, playing: false });
```

`src/systems/orbs.ts`:

```ts
import {
    defineSystem, Query, Mut, Res, Time, Input, Commands, Transform, MeshRenderer, Text, CharacterController3D,
} from 'esengine';
import { Orb, Round } from '../components';

const ROUND_SECONDS = 40;
const REACH = 100;     // a world unit is a centimetre
const PLACES = [[0, -60], [420, -200], [-480, 120], [620, 420], [-300, -620], [120, -900]] as const;

/** Starts a round when none is being played: at the start by itself, afterwards on R. */
export const roundSystem = defineSystem(
    [Query(Mut(Round)), Query(Orb), Res(Input), Res(Time), Commands()],
    (rounds, orbs, input, time, cmds) => {
        for (const [, round] of rounds) {
            if (round.playing) {
                round.timeLeft = Math.max(0, round.timeLeft - time.delta);
                if (round.timeLeft === 0 || round.found === round.total) round.playing = false;
                continue;
            }
            if (round.total > 0 && !input.isKeyPressed('KeyR')) continue;
            for (const [entity] of orbs) cmds.despawn(entity);
            PLACES.forEach(([x, z], i) => {
                cmds.spawn()
                    .insert(Transform, { position: { x, y: 60, z }, scale: { x: 0.5, y: 0.5, z: 0.5 } })
                    .insert(MeshRenderer, { mesh: 'builtin:sphere', lit: true, opaque: true, color: { r: 0.15, g: 0.75, b: 1, a: 1 } })
                    .insert(Orb, { baseY: 60, phase: i });
            });
            round.found = 0;
            round.total = PLACES.length;
            round.timeLeft = ROUND_SECONDS;
            round.playing = true;
        }
    },
    { name: 'RoundSystem' },
);

export const orbSystem = defineSystem(
    [Query(Mut(Transform), Mut(Orb)), Query(Transform, CharacterController3D), Query(Mut(Round)), Res(Time), Commands()],
    (orbs, heroes, rounds, time, cmds) => {
        const hero = [...heroes][0]?.[1].position;
        if (!hero) return;
        for (const [entity, transform, orb] of orbs) {
            orb.phase += time.delta * 3;
            transform.position.y = orb.baseY + Math.sin(orb.phase) * 12;
            if (Math.hypot(transform.position.x - hero.x, transform.position.z - hero.z) > REACH) continue;
            for (const [, round] of rounds) {
                if (!round.playing) continue;
                round.found += 1;
                cmds.despawn(entity);
            }
        }
    },
    { name: 'OrbSystem' },
);

export const hudSystem = defineSystem(
    [Query(Round, Mut(Text))],
    (huds) => {
        for (const [, round, text] of huds) {
            if (round.playing) text.content = `Orbs ${round.found} / ${round.total}   ${Math.ceil(round.timeLeft)} s`;
            else if (round.total > 0) text.content = `${round.found === round.total ? 'You found them all' : 'Out of time'}. Press R`;
        }
    },
    { name: 'HudSystem' },
);
```

`src/main.ts`:

```ts
import { addSystemToSchedule, Schedule } from 'esengine';

import './components';
import { walkSystem } from './systems/walk';
import { cameraFollowSystem } from './systems/camera';
import { roundSystem, orbSystem, hudSystem } from './systems/orbs';

addSystemToSchedule(Schedule.FixedPreUpdate, walkSystem);
addSystemToSchedule(Schedule.Update, roundSystem);
addSystemToSchedule(Schedule.Update, orbSystem);
addSystemToSchedule(Schedule.Update, hudSystem);
addSystemToSchedule(Schedule.PostUpdate, cameraFollowSystem);
```

The ops:

```json
[
  { "op": "create", "ref": "ui", "name": "UI", "components": ["Transform", "UINode", "Canvas"],
    "fields": { "Canvas.designResolution": { "x": 960, "y": 640 } } },
  { "op": "create", "name": "Hud", "parent": "$ui", "components": ["Transform", "UINode", "Text", "Round"],
    "fields": { "UINode.position": 1, "UINode.insetLeft": { "value": 24, "unit": 0 }, "UINode.insetTop": { "value": 20, "unit": 0 },
      "Text.content": "Orbs", "Text.fontSize": 28 } }
]
```

`acceptance/game.json`:

```json
{ "frames": 120,
  "inputs": [
    { "frame": 10, "kind": "key_down", "code": "KeyW" },
    { "frame": 60, "kind": "key_up", "code": "KeyW" }],
  "expect": [
    { "entity": "Hud", "component": "Round", "field": "total", "op": "==", "value": 6, "says": "the round started with its orbs" },
    { "entity": "Hud", "component": "Round", "field": "found", "op": "==", "value": 1, "says": "walking into the first orb collects it, and only it" },
    { "entity": "Hud", "component": "Round", "field": "timeLeft", "op": "<", "value": 39, "says": "the clock runs" }] }
```

## From here to the game that was asked for

Change one thing, `verify`, look, and go on. Add to the acceptance as the game grows, one expectation per mechanic.

- The rules first, then the look. These draw coloured shapes on purpose: `image_write` makes sprites, `model_write` models,
  `sound_write` sounds, `vfx_write` effects.
- Solid ground, jumping, enemies and pickups by collision: `estella-2d-gameplay`, `estella-3d-gameplay`.
- Menus, buttons and a HUD worth looking at: `estella-screen-ui`. Getting it out as a web page or a mini-game:
  `estella-shipping`.
