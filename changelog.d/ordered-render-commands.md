---
section: Changed
commits:
  - perf(render): keep already ordered draw commands in place
---
**Draw lists that arrive in paint order take less CPU time to prepare.** The renderer merges already ordered commands in place, avoiding a second copy of large sprite and UI lists.
