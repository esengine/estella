---
section: Fixed
commits:
  - fix(terrain): keep baked materials visible when surface page size changes
---
**Baked terrain stays visible while the surface page size changes.** The replacement material atlas bakes before the terrain switches its texture and page slots. The terrain keeps its existing atlas if allocation or baking fails before the switch.
