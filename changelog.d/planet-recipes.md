---
section: Added
commits:
  - feat(terrain): a planet's ground can be a recipe - a .planet.json of shape steps (noise, ridges, craters, terraces, dunes) and paint rules, made by a generator the engine carries, so a planet shows in the editor and an agent can write one; a provider was only code a running game registered
  - fix(editor): a component's json field loads in the editor - a planet recipe (or any game data a component names) was refused with no live loader for its slot, though the game read it fine
---
**Planets from a recipe.** A Planet's new Recipe names a `.planet.json`: its ground written as steps of shape (broad noise, ridged ranges, craters, terraces, dunes, each kept to where its `where` says) and rules that paint its four layers by height, slope and noise. The engine's own generator makes it, on workers, in the editor as in the game, so a planet can be seen and edited without a game running, and written by a tool. Lengths are world units, or the recipe's `unit` of them.
