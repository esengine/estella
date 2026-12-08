---
section: Fixed
commits:
  - fix(render): blend directional shadow cascades in water lighting
---
**Shallow-water caustics and translucent wave crests recover sunlight gradually at the end of directional shadow coverage.** Both effects now use the same cascade coverage as the surrounding scene.
