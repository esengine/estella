---
section: Changed
commits:
  - perf(render): reuse clipping and sorting state while building draws
---
**Draw command construction reuses clipping and sorting-group lookups.** Sprites, UI, and meshes use the same resolved state for visibility, ordering, and drawing.
