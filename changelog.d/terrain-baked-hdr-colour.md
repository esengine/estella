---
section: Fixed
commits:
  - fix(terrain): preserve highlights in baked terrain colour
---
**Baked terrain keeps its brightest material details.** Distant ground with baked terrain layers retains the bright variations of its live material, and pixels outside the bake's colour range use live shading.
