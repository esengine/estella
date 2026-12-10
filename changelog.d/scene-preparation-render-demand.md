---
section: Fixed
commits:
  - fix(render): draw pending scene preparation on demand
---
**Terrain can finish updating with a still camera.** Render on demand draws while terrain and other registered scene producers have work outstanding. A terrain page uploaded by the CPU also requests a draw when it finishes in the same update.
