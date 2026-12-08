# Tide Signal

A 2D horde-survival action game set on a scrolling coastal relay complex with five named sectors. Explore the full platform while the camera follows you and enemy waves regroup around your position. Survive for 75 seconds while the beacon comes online. Your weapon fires at the closest enemy. Press Q or tap the weapon button to switch between Spread, which covers a wide arc, and Focus, which shoots faster, heavier bolts into armored targets. Use WASD, arrow keys or the on-screen stick to move. Press Space or Start / Dash to deploy, then use the same control to dash through danger and emit a short-range attack. Recover dropped cells to add projectiles, recharge the weapon and repair the hull. Skaters flash before committing to a straight dash. Change direction once you see the flash. Press R or Retry to start over.

Open this folder as an Estella project. In the scene, select **Wave director** to edit the survival time, first-wave size, spawn interval or enemy limit. The deck, follow camera, sprite art sources, HUD meters, particle emitters and touch controls are also scene entities. Regenerate the code-drawn sprites and synthesized sound effects with `python examples/tide-signal/tools/paint.py` from the repository root with Pillow installed.

## ECS workload

- Enemies, bolts, cells and attack effects are separate component sets. Their lifetimes use deferred ECS commands and a shared cleanup tag.
- Fixed-update systems handle the horde, pursuit, attack, damage and cell collection. A grid limits projectile hit tests to nearby candidates and each bolt tests contact along the full step. Skaters carry their attack phase and locked direction in their own component. Damage and sound cues cross ECS event queues. Input, HUD and visual feedback run at presentation cadence. Impacts and dash trails use authored particle emitters with bounded burst counts. The camera disables shake when the browser requests reduced motion.
- The game publishes read-only playthrough facts through the SDK's existing probe. The driver sends input through the browser and advances the real simulation clock.

## Verification

Run from the repository root with the built SDK, Web runtime and Playwright Chromium installed. The MCP check also needs the editor checkout and its dependencies. Pass `--wasm <dir>` to the exporter or a runtime directory as the MCP check's first argument to select a different runtime.

```sh
node pipeline/bin/estella.mjs export examples/tide-signal --platform web --out output/tide-signal/web
node examples/tide-signal/tools/check-web.mjs output/tide-signal/web
node examples/tide-signal/tools/check-mcp.mjs
node pipeline/bin/estella.mjs export examples/tide-signal --platform wechat --out output/tide-signal/wechat
```

| Workflow | Coverage |
| --- | --- |
| Web playthrough | A complete 75-second win with skater attacks, combat particles, upgrades, score persistence, cleanup on retry, camera following across sectors, screen-anchored HUD, touch weapon switching and decoded Focus audio. |
| Fixed horde stress | 400 enemies dispatched on the first wave, followed by 120 measured frames. Timing is the sum of CPU system samples. It excludes work outside those systems and does not measure GPU frame time. |
| MCP scene authoring | Stdio discovery, URL scene load and UUID asset binding, entity and wave edits, readback, undo, redo, viewport capture and reopening a serialized scene with an audio change intact on the browser-hosted editor surface |
| WeChat packaging | Landscape export with a separate engine subpackage. Device play still needs verification. |

Future areas can exercise tilemap painting, navigation, authored animation, music and scene transitions while keeping the combat loop playable.

## Art direction

The built-in image generator made the [coastal relay deck](assets/art/coastal-relay.png). Its walkable rectangle is matched by the player's movement bounds. The HUD and effects are Estella scene entities.

<details>
<summary>Deck image prompt</summary>

Use case: stylized-concept. Asset type: a production-ready top-down 2D background texture for an original survival action game called Tide Signal. A complete wide, rectangular coastal electrical relay deck floats in storm-dark seawater. STRICT straight-down orthographic view, pixel-art tiles with crisp chunky individual pixel details. The rectangular deck extends from exactly 8% to 92% of canvas width and from 11% to 89% of canvas height; all areas within that rectangle are continuous flat open walkable industrial deck with no physical obstacles. Show the deck’s perimeter amber lights, a low narrow guardrail only at the deck edge, a few foam trails and dark indigo waves outside the platform. Within the deck, subtle teal steel pavers, drainage grates and flat inlaid circuit paths lead to five visually distinct large ground-painted circular station markings (center, west, east, north, south), with painted hazard lines on the outer edges. Maintain medium-low local contrast so orange player and dark red / violet enemies will read on it. Wide 5:3 framing, no perspective, no HUD, no characters, no enemies, no text, no vehicles, no tall objects, no lighting bolts in the gameplay interior, no logo or watermark. Crop nothing out. Cool subdued steel and ocean colors, thin amber accents; polished handcrafted coastal industrial atmosphere.

</details>
