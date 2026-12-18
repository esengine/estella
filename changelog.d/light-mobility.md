---
section: Added
commits:
  - "feat(lightmap): a Light says what a bake may assume about it - Mobility, Realtime, Stationary or Static - and every collector reads lights and lightmap receivers through one rule in the SDK"
  - "feat(editor): a light whose Mobility says it holds still but which pulses or follows the environment's sun says so on the light, and the bake collector reads lightmap receivers and lights by the SDK's one rule"
---
**A light has a Mobility setting — Realtime, Stationary or Static — saying what a lightmap bake may assume about it.** Realtime lights may move or change; Stationary ones stay put and keep their colour; Static ones never change. The Details panel, `get_diagnostics` and `bake-scene` flag a Stationary or Static light that pulses or follows the environment's sun, and the bake takes such a light as Realtime. Changing a light's mobility marks the scene's bake out of date; lights left Realtime keep the bakes already made.
