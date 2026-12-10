---
section: Fixed
commits:
  - fix(terrain): displace unpainted ground with its fallback layer
---
**Unpainted ground now uses its visible material layer for height displacement.** Terrain with opacity layers can meet an unpainted area without dropping to its original mesh height along the boundary. Exported terrain also keeps its authored paint bindings when the cook renames layer files.
