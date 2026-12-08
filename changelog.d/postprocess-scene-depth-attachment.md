---
section: Fixed
commits:
  - fix(render): keep scene depth attached for effects that sample it
---
**Depth-based effects have depth as soon as terrain appears.** A camera with a depth-reading effect keeps the scene depth attachment even while its meshes are loading, so the first draw can use its material's depth output.
