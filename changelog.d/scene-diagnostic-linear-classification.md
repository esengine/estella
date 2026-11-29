---
section: Changed
commits:
  - perf(scene): classify load diagnostics in a single pass
---
**Large invalid scenes fail validation faster.** The loader checks each diagnostic once and keeps the same warning order and rejection rules.
