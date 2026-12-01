---
section: Changed
commits:
  - perf(render): reuse projected turns in sprite and UI batches
---
**Sprites and UI visuals need fewer rotation calculations per frame.** Bounds and batch geometry share the projected Z rotation, including for quads, sliced images and filled controls.
