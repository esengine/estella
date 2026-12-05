---
section: Fixed
commits:
  - fix(render): anchor sky environment lighting to world clouds
---
**Sky lighting and reflections follow world-anchored clouds.** On flat worlds, the environment bake now samples the cloud layers at the camera's world position. Moving upper clouds also refresh the baked environment when they are visible.
