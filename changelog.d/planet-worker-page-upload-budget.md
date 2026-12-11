---
section: Changed
commits:
  - perf(terrain): share the frame budget for terrain and planet page uploads
---
**Planet graphics uploads from terrain workers now follow the same frame budget as flat terrain.** Pages continue to arrive over subsequent frames when a worker delivers a batch together.
