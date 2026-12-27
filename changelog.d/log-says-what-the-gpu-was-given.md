---
section: Added
commits:
  - feat(render): the engine keeps the largest submissions it gave the GPU
  - feat(editor): the log says what the GPU was given when its process goes
---
**When the graphics process ends, `main-errors.log` says how much work the editor and the game had given it.** A `gpu-work`
entry for each names the graphics backend and the largest single submissions so far: their passes, draws and resource
bindings, when they were made and the render pass that made the most of them, with the times Play last started and stopped.
A submission of 5,000 passes or 1,000,000 bindings is logged as soon as it is seen, and again each time the largest has
doubled. A game can read the same figures with `getSubmissionPeaks()`.
