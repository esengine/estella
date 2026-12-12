---
section: Fixed
commits:
  - fix(terrain): retry flat terrain draw preparation after graphics recovery
---
**Streamed terrain can appear after its first draw allocation fails.** Incomplete drawing resources are released, and a restored graphics device can prepare the terrain again without reopening the scene.
