---
section: Changed
commits:
  - perf(render): reuse placement selection in caustic receiver captures
---
**Water caustics reuse the visible instances of large placement groups.** Moving a group or changing the capture bounds or active distance limits refreshes the selection.
