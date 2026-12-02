---
section: Changed
commits:
  - perf(render): reuse packed rows of visible mesh instances
---
**Mesh instance batches reuse rows when the same placements remain visible.** Frustum, distance, and detail-level selection can retain their packed instance data across frames when the source records and selection agree.
