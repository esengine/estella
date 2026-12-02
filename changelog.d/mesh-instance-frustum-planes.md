---
section: Changed
commits:
  - perf(render): skip covered frustum planes for mesh instances
---
**Large instance groups spend less CPU time on frustum checks as the camera moves.** The group bounds rule out planes that cannot clip any of its instances while preserving checks at the view edges.
