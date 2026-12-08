---
section: Fixed
commits:
  - fix(water): filter distant surface detail in render-local space
---
**Distant water keeps its fine detail filtered in large worlds.** The renderer measures the area a pixel covers before adding the world origin, so unresolved waves, ripples and foam no longer lose their filtering as the scene moves far from zero.
