# Tide Signal

A 2D horde-survival action game set on a coastal relay deck. Survive for 75 seconds while the beacon comes online. Your weapon fires at the closest enemy. Use WASD, arrow keys or the on-screen stick to move. Press Space or Start / Dash to deploy, then use the same control to dash through danger and emit a short-range attack. Recover dropped cells to add projectiles, recharge the weapon and repair the hull. Press R or Retry to start over.

Open this folder as an Estella project. In the scene, select **Wave director** to edit the survival time, first-wave size, spawn interval or enemy limit. The deck, sprite art sources, HUD and touch controls are also scene entities. Repaint the original sprites with `python examples/tide-signal/tools/paint.py` from the repository root with Pillow installed.

## ECS workload

- Enemies, bolts, cells and attack effects are separate component sets. Their lifetimes use deferred ECS commands and a shared cleanup tag.
- Fixed-update systems handle the horde, pursuit, attack, damage and cell collection. A grid limits projectile hit tests to nearby candidates. Damage crosses the ECS event queue. Input and HUD run at presentation cadence.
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
| Web playthrough | A complete 75-second win, upgrades, score persistence, cleanup on retry and narrow touch input |
| Fixed horde stress | 400 enemies dispatched on the first wave, followed by 120 measured frames. Timing is the sum of CPU system samples. It excludes work outside those systems and does not measure GPU frame time. |
| MCP scene authoring | Stdio discovery, URL scene load and UUID asset binding, entity and wave edits, readback, serialization, undo, redo and viewport capture on the browser-hosted editor surface |
| WeChat packaging | Landscape export with a separate engine subpackage. Device play still needs verification. |

Future areas can exercise tilemap painting, navigation, authored animation, sound and scene transitions while keeping the combat loop playable.
