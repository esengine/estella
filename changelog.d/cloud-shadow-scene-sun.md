---
section: Fixed
commits:
  - fix(render): cast cloud shadows along the scene light
---

**Cloud shadows follow the scene's directional light when Follow Sun is off.** Adjusting the visible sun in the sky now preserves the cloud shadows cast by the light that illuminates the ground.
