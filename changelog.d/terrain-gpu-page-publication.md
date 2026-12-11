---
section: Fixed
commits:
  - fix(terrain): publish GPU pages after all atlas writes complete
---
**Terrain stays on its existing page while the GPU bakes a replacement.** Height, paint and the height decode range become visible together. Canceling a bake no longer invalidates ranges used by visible pages.
