---
section: Fixed
commits:
  - fix(render): preserve sky coverage through vignette
---
**Vignette preserves antialiased sky silhouettes.** Highlight compression applied after vignette keeps the sky and foreground separate at their shared edge, removing the bright rim.
