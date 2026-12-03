---
section: Changed
commits:
  - perf(planet): spread terrain page encoding across frames
---
**Planet terrain spreads main-thread page encoding across frames.** Heights, normals and paint are encoded in batches, and a page becomes available to draw once it is complete.
