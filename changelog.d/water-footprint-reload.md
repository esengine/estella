---
section: Fixed
commits:
  - fix(water): keep custom shorelines through mesh reloads
---
**Custom water keeps its shoreline if a mesh reload fails.** The last readable outline still drives rendering, water depth, and vegetation. When a replacement mesh is readable, the water uses its own outline even if other bodies still hold an earlier mesh handle.
