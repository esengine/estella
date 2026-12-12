---
section: Fixed
commits:
  - fix(app): a stepped frame lets work handed to a worker answer before the next - stepFrames awaited microtasks alone, so a tool stepping a game held back every worker reply: the water's bake stood still, the plants that wait for it never grew and the ground stayed untextured however many frames were stepped
---
**Stepping a game lets its background work finish.** Frames stepped by a tool or a test (`App.stepFrames`, the editor's step) now let work handed to workers answer between frames, as a running game does. Before, a stepped game held every worker reply back: the water never finished baking, the grass that waits for it never grew and the ground stayed untextured, however many frames were stepped.
