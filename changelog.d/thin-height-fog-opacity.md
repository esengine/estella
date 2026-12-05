---
section: Fixed
commits:
  - fix(render): preserve opacity in very thin height fog
---
**Very thin Height Fog keeps its gradual change with distance.** The analytic and volumetric fog passes now share the calculation that preserves opacity close to clear air.
