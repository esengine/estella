---
section: Fixed
commits:
  - fix(render): preserve reflected surface colour across wide depth ranges
---
**Screen-space reflections keep the colour of the surface they hit.** At wide perspective depth ranges, glossy reflections keep background colours from leaking across silhouettes.
