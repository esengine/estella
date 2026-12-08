---
section: Fixed
commits:
  - fix(render): wait for procedural scenery during shader warm-up
---
**Keep the loading screen up while procedural scenery prepares.** Shader warm-up waits for generated world assets and chunks that can still draw, so scenery can appear on the first visible frame.
