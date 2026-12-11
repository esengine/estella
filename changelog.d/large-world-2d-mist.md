---
section: Fixed
commits:
  - fix(render): keep 2D mist detailed far from the world origin
---
**2D mist keeps its banks and fine detail in large worlds.** Fog noise follows world coordinates through render-origin shifts instead of collapsing to a flat tint.
